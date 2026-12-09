/* =============================================================================
   Thrivence Pricing Tool - SQL database in Microsoft Fabric
   -----------------------------------------------------------------------------
   Run this whole script once in the Fabric SQL query editor (or SSMS / VS Code
   connected to the database). It is safe to re-run.

   Design
   - The app never touches tables directly. It only calls four stored
     procedures, which Fabric API for GraphQL exposes as mutations:
        pricing.SaveProject    -> executeSaveProject
        pricing.ListProjects   -> executeListProjects
        pricing.GetProject     -> executeGetProject
        pricing.DeleteProject  -> executeDeleteProject
   - App users get EXECUTE on the pricing schema and nothing else, so they
     cannot read or change the tables except through these procedures.
   - The full project document is kept in Project.ProjectJson (so the app can
     reload exactly what it saved) AND broken out into Phase / Assignment
     rows so Power BI and OneLake consumers get clean relational tables.
   - Consultant COST RATES ARE NEVER STORED. SaveProject rejects any payload
     that contains a costRate field.
   - Procedure parameters are all NVARCHAR so the GraphQL argument types are
     plain String, which keeps the browser code simple.
   ============================================================================= */

IF SCHEMA_ID(N'pricing') IS NULL
    EXEC(N'CREATE SCHEMA pricing AUTHORIZATION dbo;');
GO

/* ----------------------------------------------------------------- Tables -- */

IF OBJECT_ID(N'pricing.Project', N'U') IS NULL
CREATE TABLE pricing.Project
(
    ProjectId        UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Project PRIMARY KEY,
    Name             NVARCHAR(200)    NOT NULL,
    Client           NVARCHAR(200)    NOT NULL,
    TargetMarginPct  DECIMAL(5,2)     NULL,
    TotalHours       DECIMAL(12,2)    NULL,   -- computed by the app at save time
    TotalRevenue     DECIMAL(14,2)    NULL,   -- computed by the app at save time
    SchemaVersion    INT              NOT NULL CONSTRAINT DF_Project_SchemaVersion DEFAULT (3),
    ProjectJson      NVARCHAR(MAX)    NOT NULL CONSTRAINT CK_Project_ProjectJson CHECK (ISJSON(ProjectJson) = 1),
    CreatedAt        DATETIME2(0)     NOT NULL CONSTRAINT DF_Project_CreatedAt DEFAULT (SYSUTCDATETIME()),
    CreatedBy        NVARCHAR(256)    NOT NULL CONSTRAINT DF_Project_CreatedBy DEFAULT (SUSER_SNAME()),
    UpdatedAt        DATETIME2(0)     NOT NULL CONSTRAINT DF_Project_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    UpdatedBy        NVARCHAR(256)    NOT NULL CONSTRAINT DF_Project_UpdatedBy DEFAULT (SUSER_SNAME())
);
GO

IF OBJECT_ID(N'pricing.Phase', N'U') IS NULL
CREATE TABLE pricing.Phase
(
    ProjectId   UNIQUEIDENTIFIER NOT NULL,
    PhaseId     NVARCHAR(64)     NOT NULL,
    SortOrder   INT              NOT NULL,
    Name        NVARCHAR(200)    NOT NULL,
    StartDate   DATE             NULL,
    EndDate     DATE             NULL,
    CONSTRAINT PK_Phase PRIMARY KEY (ProjectId, PhaseId),
    CONSTRAINT FK_Phase_Project FOREIGN KEY (ProjectId)
        REFERENCES pricing.Project (ProjectId) ON DELETE CASCADE
);
GO

IF OBJECT_ID(N'pricing.Assignment', N'U') IS NULL
CREATE TABLE pricing.Assignment
(
    ProjectId     UNIQUEIDENTIFIER NOT NULL,
    PhaseId       NVARCHAR(64)     NOT NULL,
    AssignmentId  NVARCHAR(64)     NOT NULL,
    ResourceId    NVARCHAR(64)     NOT NULL,
    HoursPerWeek  DECIMAL(6,2)     NOT NULL,
    BillingRate   DECIMAL(10,2)    NOT NULL,
    CONSTRAINT PK_Assignment PRIMARY KEY (ProjectId, PhaseId, AssignmentId),
    CONSTRAINT FK_Assignment_Phase FOREIGN KEY (ProjectId, PhaseId)
        REFERENCES pricing.Phase (ProjectId, PhaseId) ON DELETE CASCADE
);
GO

/* ------------------------------------------------------------- Procedures -- */

CREATE OR ALTER PROCEDURE pricing.SaveProject
    @ProjectId   NVARCHAR(36),    -- '' (empty) to create a new project
    @ProjectJson NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF ISJSON(@ProjectJson) <> 1
        THROW 50001, N'ProjectJson is not valid JSON.', 1;

    IF @ProjectJson LIKE N'%"costRate"%' OR @ProjectJson LIKE N'%"cost"%'
        THROW 50002, N'Cost data must not be saved to the database.', 1;

    DECLARE @Id UNIQUEIDENTIFIER =
        CASE WHEN NULLIF(LTRIM(RTRIM(@ProjectId)), N'') IS NULL THEN NEWID()
             ELSE TRY_CONVERT(UNIQUEIDENTIFIER, @ProjectId) END;

    IF @Id IS NULL
        THROW 50003, N'ProjectId is not a valid GUID.', 1;

    DECLARE @Name         NVARCHAR(200) = LEFT(ISNULL(JSON_VALUE(@ProjectJson, N'$.name'),   N''), 200),
            @Client       NVARCHAR(200) = LEFT(ISNULL(JSON_VALUE(@ProjectJson, N'$.client'), N''), 200),
            @TargetMargin DECIMAL(5,2)  = TRY_CONVERT(DECIMAL(5,2),  JSON_VALUE(@ProjectJson, N'$.targetMargin')),
            @TotalHours   DECIMAL(12,2) = TRY_CONVERT(DECIMAL(12,2), JSON_VALUE(@ProjectJson, N'$.totals.hours')),
            @TotalRevenue DECIMAL(14,2) = TRY_CONVERT(DECIMAL(14,2), JSON_VALUE(@ProjectJson, N'$.totals.revenue')),
            @Version      INT           = ISNULL(TRY_CONVERT(INT, JSON_VALUE(@ProjectJson, N'$.version')), 3),
            @User         NVARCHAR(256) = SUSER_SNAME(),
            @Now          DATETIME2(0)  = SYSUTCDATETIME();

    BEGIN TRANSACTION;

    UPDATE pricing.Project
       SET Name = @Name, Client = @Client, TargetMarginPct = @TargetMargin,
           TotalHours = @TotalHours, TotalRevenue = @TotalRevenue,
           SchemaVersion = @Version, ProjectJson = @ProjectJson,
           UpdatedAt = @Now, UpdatedBy = @User
     WHERE ProjectId = @Id;

    IF @@ROWCOUNT = 0
        INSERT pricing.Project
               (ProjectId, Name, Client, TargetMarginPct, TotalHours, TotalRevenue,
                SchemaVersion, ProjectJson, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy)
        VALUES (@Id, @Name, @Client, @TargetMargin, @TotalHours, @TotalRevenue,
                @Version, @ProjectJson, @Now, @User, @Now, @User);

    -- Replace the relational breakdown with what was just saved.
    DELETE pricing.Phase WHERE ProjectId = @Id;   -- cascades to Assignment

    INSERT pricing.Phase (ProjectId, PhaseId, SortOrder, Name, StartDate, EndDate)
    SELECT @Id,
           LEFT(ph.id, 64),
           CONVERT(INT, p.[key]),
           LEFT(ISNULL(ph.name, N''), 200),
           TRY_CONVERT(DATE, NULLIF(ph.startDate, N'')),
           TRY_CONVERT(DATE, NULLIF(ph.endDate,   N''))
      FROM OPENJSON(@ProjectJson, N'$.phases') AS p
     CROSS APPLY OPENJSON(p.value)
           WITH (id NVARCHAR(200) N'$.id', name NVARCHAR(400) N'$.name',
                 startDate NVARCHAR(30) N'$.startDate', endDate NVARCHAR(30) N'$.endDate') AS ph;

    INSERT pricing.Assignment (ProjectId, PhaseId, AssignmentId, ResourceId, HoursPerWeek, BillingRate)
    SELECT @Id,
           LEFT(ph.id, 64),
           LEFT(a.id, 64),
           LEFT(a.resourceId, 64),
           ISNULL(TRY_CONVERT(DECIMAL(6,2),  a.hoursPerWeek), 0),
           ISNULL(TRY_CONVERT(DECIMAL(10,2), a.billingRate),  0)
      FROM OPENJSON(@ProjectJson, N'$.phases')
           WITH (id NVARCHAR(200) N'$.id', assignments NVARCHAR(MAX) N'$.assignments' AS JSON) AS ph
     CROSS APPLY OPENJSON(ph.assignments)
           WITH (id NVARCHAR(200) N'$.id', resourceId NVARCHAR(200) N'$.resourceId',
                 hoursPerWeek NVARCHAR(40) N'$.hoursPerWeek', billingRate NVARCHAR(40) N'$.billingRate') AS a;

    COMMIT TRANSACTION;

    SELECT CONVERT(NVARCHAR(36), ProjectId) AS ProjectId, Name, Client, UpdatedAt, UpdatedBy
      FROM pricing.Project
     WHERE ProjectId = @Id;
END;
GO

CREATE OR ALTER PROCEDURE pricing.ListProjects
AS
BEGIN
    SET NOCOUNT ON;
    SELECT CONVERT(NVARCHAR(36), ProjectId) AS ProjectId,
           Name, Client, TotalHours, TotalRevenue,
           CreatedAt, CreatedBy, UpdatedAt, UpdatedBy
      FROM pricing.Project
     ORDER BY UpdatedAt DESC;
END;
GO

CREATE OR ALTER PROCEDURE pricing.GetProject
    @ProjectId NVARCHAR(36)
AS
BEGIN
    SET NOCOUNT ON;
    SELECT CONVERT(NVARCHAR(36), ProjectId) AS ProjectId,
           ProjectJson, UpdatedAt, UpdatedBy
      FROM pricing.Project
     WHERE ProjectId = TRY_CONVERT(UNIQUEIDENTIFIER, @ProjectId);
END;
GO

CREATE OR ALTER PROCEDURE pricing.DeleteProject
    @ProjectId NVARCHAR(36)
AS
BEGIN
    SET NOCOUNT ON;
    DELETE pricing.Project WHERE ProjectId = TRY_CONVERT(UNIQUEIDENTIFIER, @ProjectId);
    SELECT @@ROWCOUNT AS DeletedCount;
END;
GO

/* ------------------------------------------------------------ Permissions -- */
/* App users only get EXECUTE on the pricing schema. Because the procedures
   and tables share an owner (dbo), ownership chaining lets the procedures read
   and write the tables while the users themselves cannot.                   */

IF DATABASE_PRINCIPAL_ID(N'pricing_app_user') IS NULL
    CREATE ROLE pricing_app_user;
GO
GRANT EXECUTE ON SCHEMA::pricing TO pricing_app_user;
GO

/* Then add the Entra ID security group for pricing-tool users. Replace the
   name below with your group's exact display name and run these two lines:

   CREATE USER [Pricing Tool Users] FROM EXTERNAL PROVIDER;
   ALTER ROLE pricing_app_user ADD MEMBER [Pricing Tool Users];
*/
