/* =============================================================================
   Thrivence Pricing Tool -- SQL database in Microsoft Fabric
   02_procedures.sql : the app's data API (run after 01_schema.sql; re-runnable)
   -----------------------------------------------------------------------------
   The browser never touches tables. Fabric API for GraphQL exposes each
   procedure below as a mutation named execute<ProcedureName>, and the app
   calls them as the signed-in user (single sign-on).

   Conventions, so the GraphQL layer stays trivial:
   - Every parameter is NVARCHAR, so every GraphQL argument is a String.
     Complex input arrives as one JSON document (@Payload).
   - Every procedure returns exactly one row with one column, Result, holding
     a JSON document. Rows use the same snake_case field names the app used
     with Supabase.
   - Identity comes from the database connection (SUSER_SNAME()), never from
     the request, so "created by", "last edited by" and the admin check can't
     be spoofed from the browser.
   - Admin-only procedures check pricing.IsAdmin() and fail otherwise. This
     replaces the old client-side-only gate.
   ============================================================================= */

/* ---------------------------------------------------------------- Helpers -- */

CREATE OR ALTER FUNCTION pricing.CurrentUserEmail()
RETURNS NVARCHAR(256)
AS
BEGIN
    RETURN LOWER(SUSER_SNAME());
END;
GO

CREATE OR ALTER FUNCTION pricing.IsAdmin()
RETURNS BIT
AS
BEGIN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM pricing.admins WHERE LOWER(email) = pricing.CurrentUserEmail())
                THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END;
END;
GO

/* ------------------------------------------------------ Reference data ---- */

-- Everything the app loads at start-up: tiers, active team members (with the
-- cost rates margin math needs), clients with project counts, and the
-- signed-in user's admin status. The admin list is only returned to admins.
CREATE OR ALTER PROCEDURE pricing.GetReferenceData
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @IsAdmin BIT = pricing.IsAdmin();

    SELECT Result = (
        SELECT
            me = JSON_QUERY((SELECT email = pricing.CurrentUserEmail(), is_admin = @IsAdmin
                               FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)),
            roles = JSON_QUERY(ISNULL((
                SELECT id, name, cost_rate, minimum_rate, maximum_rate, default_rate, sort_order
                  FROM pricing.roles
                 ORDER BY sort_order, name
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            resources = JSON_QUERY(ISNULL((
                SELECT id, name, title, role_id, resource_type, cost_rate, active, is_md_approver, is_pm
                  FROM pricing.resources
                 WHERE active = 1
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            clients = JSON_QUERY(ISNULL((
                SELECT c.id, c.name,
                       project_count = (SELECT COUNT(*) FROM pricing.projects p WHERE p.client_id = c.id)
                  FROM pricing.clients c
                 ORDER BY c.name
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            admins = JSON_QUERY(CASE WHEN @IsAdmin = 1 THEN ISNULL((
                SELECT email, name, created_at
                  FROM pricing.admins
                 ORDER BY created_at
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]') ELSE N'[]' END)
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

CREATE OR ALTER PROCEDURE pricing.CreateClient
    @Name NVARCHAR(200)
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Clean NVARCHAR(200) = LTRIM(RTRIM(@Name));
    IF @Clean IS NULL OR @Clean = N''
        THROW 50010, N'Client name is required.', 1;

    DECLARE @Id NVARCHAR(64) = (SELECT TOP (1) id FROM pricing.clients WHERE LOWER(name) = LOWER(@Clean) ORDER BY created_at);
    IF @Id IS NULL
    BEGIN
        SET @Id = LOWER(CONVERT(NVARCHAR(36), NEWID()));
        INSERT pricing.clients (id, name) VALUES (@Id, @Clean);
    END;

    SELECT Result = (SELECT id, name FROM pricing.clients WHERE id = @Id
                       FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

/* ---------------------------------------------------------------- Reads ---- */

CREATE OR ALTER PROCEDURE pricing.ListProjects
AS
BEGIN
    SET NOCOUNT ON;
    SELECT Result = ISNULL((
        SELECT p.id, p.name, p.client, p.project_type, p.updated_at, p.client_id,
               client_name    = COALESCE(c.name, p.client, N''),
               scenario_count = (SELECT COUNT(*) FROM pricing.scenarios s WHERE s.project_id = p.id)
          FROM pricing.projects p
          LEFT JOIN pricing.clients c ON c.id = p.client_id
         ORDER BY p.updated_at DESC
           FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]');
END;
GO

CREATE OR ALTER PROCEDURE pricing.GetProject
    @ProjectId NVARCHAR(64)
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM pricing.projects WHERE id = @ProjectId)
        THROW 50404, N'Project not found.', 1;

    SELECT Result = (
        SELECT
            project = JSON_QUERY((
                SELECT p.id, p.name, p.client, p.client_id, client_name = c.name,
                       p.description, p.project_type, p.target_revenue, p.target_margin, p.notes,
                       p.md_resource_id, p.pm_resource_id,
                       p.created_by_email, p.created_by_name, p.created_at,
                       p.last_edited_by_email, p.last_edited_by_name, p.last_edited_at, p.updated_at
                  FROM pricing.projects p
                  LEFT JOIN pricing.clients c ON c.id = p.client_id
                 WHERE p.id = @ProjectId
                   FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)),
            assessment = JSON_QUERY((
                SELECT project_id, scope_ambiguity, stakeholder_complexity, staffing_risk,
                       timeline_pressure, data_system_dependencies, commercial_risk, notes, updated_at
                  FROM pricing.complexity_assessments
                 WHERE project_id = @ProjectId
                   FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)),
            scenarios = JSON_QUERY(ISNULL((
                SELECT id, project_id, name, notes, is_preferred, archived, fixed_fee_price, created_at, updated_at
                  FROM pricing.scenarios
                 WHERE project_id = @ProjectId
                 ORDER BY created_at
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]'))
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

CREATE OR ALTER PROCEDURE pricing.GetScenario
    @ScenarioId NVARCHAR(64)
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM pricing.scenarios WHERE id = @ScenarioId)
        THROW 50404, N'Scenario not found.', 1;

    SELECT Result = (
        SELECT
            scenario = JSON_QUERY((
                SELECT id, project_id, name, notes, is_preferred, archived, fixed_fee_price, created_at, updated_at
                  FROM pricing.scenarios WHERE id = @ScenarioId
                   FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)),
            phases = JSON_QUERY(ISNULL((
                SELECT id, project_id, scenario_id, name, start_date, end_date, sort_order
                  FROM pricing.phases WHERE scenario_id = @ScenarioId
                 ORDER BY sort_order
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            resource_ids = JSON_QUERY(ISNULL((
                SELECT resource_id
                  FROM pricing.scenario_resources WHERE scenario_id = @ScenarioId
                   FOR JSON PATH), N'[]')),
            assignments = JSON_QUERY(ISNULL((
                SELECT a.id, a.phase_id, a.resource_id, a.hours_per_week, a.vacation_days, a.billing_rate
                  FROM pricing.assignments a
                  JOIN pricing.phases ph ON ph.id = a.phase_id
                 WHERE ph.scenario_id = @ScenarioId
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            fee_addons = JSON_QUERY(ISNULL((
                SELECT id, scenario_id, name, fee_type, cost, margin_pct, sort_order
                  FROM pricing.scenario_fee_addons WHERE scenario_id = @ScenarioId
                 ORDER BY sort_order
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]'))
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

-- All scenarios of a project, plus the phases, assignments and fee add-ons of
-- the non-archived ones, for the Scenarios comparison view.
CREATE OR ALTER PROCEDURE pricing.GetProjectComparison
    @ProjectId NVARCHAR(64)
AS
BEGIN
    SET NOCOUNT ON;
    SELECT Result = (
        SELECT
            scenarios = JSON_QUERY(ISNULL((
                SELECT id, project_id, name, notes, is_preferred, archived, fixed_fee_price, created_at, updated_at
                  FROM pricing.scenarios WHERE project_id = @ProjectId
                 ORDER BY created_at
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            phases = JSON_QUERY(ISNULL((
                SELECT ph.id, ph.project_id, ph.scenario_id, ph.name, ph.start_date, ph.end_date, ph.sort_order
                  FROM pricing.phases ph
                  JOIN pricing.scenarios s ON s.id = ph.scenario_id
                 WHERE s.project_id = @ProjectId AND s.archived = 0
                 ORDER BY ph.sort_order
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            assignments = JSON_QUERY(ISNULL((
                SELECT a.id, a.phase_id, a.resource_id, a.hours_per_week, a.vacation_days, a.billing_rate
                  FROM pricing.assignments a
                  JOIN pricing.phases ph ON ph.id = a.phase_id
                  JOIN pricing.scenarios s ON s.id = ph.scenario_id
                 WHERE s.project_id = @ProjectId AND s.archived = 0
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')),
            fee_addons = JSON_QUERY(ISNULL((
                SELECT f.id, f.scenario_id, f.name, f.fee_type, f.cost, f.margin_pct, f.sort_order
                  FROM pricing.scenario_fee_addons f
                  JOIN pricing.scenarios s ON s.id = f.scenario_id
                 WHERE s.project_id = @ProjectId AND s.archived = 0
                 ORDER BY f.sort_order
                   FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]'))
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

/* ------------------------------------------------------- Save a project ---- */
/* One transaction replaces what the app used to do in ~15 separate Supabase
   calls: project row, complexity assessment, the active scenario, its roster,
   phases, assignments and fee add-ons. Either everything saves or nothing does.

   @Payload:
   {
     "editor_name": "Jane Doe",
     "project":    { "id": null|"...", "name", "client", "client_id", "description", "project_type",
                     "target_revenue", "target_margin", "notes", "md_resource_id", "pm_resource_id" },
     "assessment": { "scope_ambiguity": 1-5|null, ..., "notes" },
     "scenario":   { "id": null|"...", "name", "notes", "archived", "fixed_fee_price", "is_preferred" },
     "resource_ids": ["...", ...],
     "phases":     [ { "name", "start_date", "end_date",
                       "assignments": [ { "resource_id", "hours_per_week", "vacation_days", "billing_rate" } ] } ],
     "fee_addons": [ { "name", "fee_type", "cost", "margin_pct" } ]
   }
   Returns the project and scenario IDs, audit fields and the new phase IDs
   in order (phases and assignments are replaced wholesale, as before).     */
CREATE OR ALTER PROCEDURE pricing.SaveProject
    @Payload NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF @Payload IS NULL OR ISJSON(@Payload) <> 1
        THROW 50001, N'Payload is not valid JSON.', 1;

    DECLARE @Email      NVARCHAR(256)     = pricing.CurrentUserEmail(),
            @EditorName NVARCHAR(200)     = LEFT(JSON_VALUE(@Payload, N'$.editor_name'), 200),
            @Now        DATETIMEOFFSET(0) = SYSDATETIMEOFFSET(),
            @ProjectId  NVARCHAR(64)      = NULLIF(JSON_VALUE(@Payload, N'$.project.id'), N''),
            @ScenarioId NVARCHAR(64)      = NULLIF(JSON_VALUE(@Payload, N'$.scenario.id'), N''),
            @NewProject BIT = 0,
            @NewScenario BIT = 0;

    DECLARE @Name NVARCHAR(300), @Client NVARCHAR(200), @ClientId NVARCHAR(64), @Description NVARCHAR(MAX),
            @ProjectType NVARCHAR(30), @TargetRevenue DECIMAL(14,2), @TargetMargin DECIMAL(6,2),
            @Notes NVARCHAR(MAX), @MdId NVARCHAR(64), @PmId NVARCHAR(64);
    SELECT @Name = ISNULL(name, N''), @Client = client, @ClientId = NULLIF(client_id, N''),
           @Description = description, @ProjectType = ISNULL(NULLIF(project_type, N''), N'time_materials'),
           @TargetRevenue = target_revenue, @TargetMargin = target_margin, @Notes = notes,
           @MdId = NULLIF(md_resource_id, N''), @PmId = NULLIF(pm_resource_id, N'')
      FROM OPENJSON(@Payload, N'$.project')
           WITH (name NVARCHAR(300), client NVARCHAR(200), client_id NVARCHAR(64), description NVARCHAR(MAX),
                 project_type NVARCHAR(30), target_revenue DECIMAL(14,2), target_margin DECIMAL(6,2),
                 notes NVARCHAR(MAX), md_resource_id NVARCHAR(64), pm_resource_id NVARCHAR(64));

    IF JSON_QUERY(@Payload, N'$.project') IS NULL OR JSON_QUERY(@Payload, N'$.scenario') IS NULL
        THROW 50001, N'Payload must contain project and scenario objects.', 1;
    IF @ProjectType NOT IN (N'time_materials', N'fixed_fee', N'milestone')
        THROW 50002, N'Unknown project type.', 1;

    DECLARE @ScName NVARCHAR(200), @ScNotes NVARCHAR(MAX), @ScArchived BIT, @ScFixedFee DECIMAL(14,2), @ScPreferred BIT;
    SELECT @ScName = ISNULL(NULLIF(name, N''), N'Base Scenario'), @ScNotes = notes,
           @ScArchived = ISNULL(archived, 0), @ScFixedFee = fixed_fee_price, @ScPreferred = ISNULL(is_preferred, 0)
      FROM OPENJSON(@Payload, N'$.scenario')
           WITH (name NVARCHAR(200), notes NVARCHAR(MAX), archived BIT, fixed_fee_price DECIMAL(14,2), is_preferred BIT);

    IF @ProjectId IS NULL
    BEGIN
        SET @ProjectId = LOWER(CONVERT(NVARCHAR(36), NEWID()));
        SET @NewProject = 1;
    END
    ELSE IF NOT EXISTS (SELECT 1 FROM pricing.projects WHERE id = @ProjectId)
        THROW 50404, N'Project not found. It may have been deleted.', 1;

    IF @ScenarioId IS NULL
    BEGIN
        SET @ScenarioId = LOWER(CONVERT(NVARCHAR(36), NEWID()));
        SET @NewScenario = 1;
    END
    ELSE IF NOT EXISTS (SELECT 1 FROM pricing.scenarios WHERE id = @ScenarioId AND project_id = @ProjectId)
        THROW 50404, N'Scenario not found on this project.', 1;

    -- Parse phases once, giving each a new ID, so the IDs can be returned.
    DECLARE @Phases TABLE (idx INT PRIMARY KEY, id NVARCHAR(64) NOT NULL, name NVARCHAR(200) NOT NULL,
                           start_date DATE NULL, end_date DATE NULL, assignments NVARCHAR(MAX) NULL);
    INSERT @Phases (idx, id, name, start_date, end_date, assignments)
    SELECT CONVERT(INT, j.[key]), LOWER(CONVERT(NVARCHAR(36), NEWID())), ISNULL(ph.name, N''),
           TRY_CONVERT(DATE, NULLIF(ph.start_date, N'')), TRY_CONVERT(DATE, NULLIF(ph.end_date, N'')),
           ph.assignments
      FROM OPENJSON(@Payload, N'$.phases') AS j
     CROSS APPLY OPENJSON(j.value)
           WITH (name NVARCHAR(200), start_date NVARCHAR(30), end_date NVARCHAR(30),
                 assignments NVARCHAR(MAX) AS JSON) AS ph;

    BEGIN TRANSACTION;

    -- Project
    IF @NewProject = 1
        INSERT pricing.projects
               (id, name, client, client_id, description, project_type, target_revenue, target_margin, notes,
                md_resource_id, pm_resource_id, created_by_email, created_by_name, created_at,
                last_edited_by_email, last_edited_by_name, last_edited_at, updated_at)
        VALUES (@ProjectId, @Name, @Client, @ClientId, @Description, @ProjectType, @TargetRevenue, @TargetMargin, @Notes,
                @MdId, @PmId, @Email, @EditorName, @Now,
                @Email, @EditorName, @Now, @Now);
    ELSE
        UPDATE pricing.projects
           SET name = @Name, client = @Client, client_id = @ClientId, description = @Description,
               project_type = @ProjectType, target_revenue = @TargetRevenue, target_margin = @TargetMargin,
               notes = @Notes, md_resource_id = @MdId, pm_resource_id = @PmId,
               last_edited_by_email = @Email, last_edited_by_name = @EditorName, last_edited_at = @Now,
               updated_at = @Now
         WHERE id = @ProjectId;

    -- Complexity assessment (one row per project)
    DELETE pricing.complexity_assessments WHERE project_id = @ProjectId;
    INSERT pricing.complexity_assessments
           (project_id, scope_ambiguity, stakeholder_complexity, staffing_risk, timeline_pressure,
            data_system_dependencies, commercial_risk, notes, updated_at)
    SELECT @ProjectId, scope_ambiguity, stakeholder_complexity, staffing_risk, timeline_pressure,
           data_system_dependencies, commercial_risk, ISNULL(notes, N''), @Now
      FROM OPENJSON(@Payload, N'$.assessment')
           WITH (scope_ambiguity TINYINT, stakeholder_complexity TINYINT, staffing_risk TINYINT,
                 timeline_pressure TINYINT, data_system_dependencies TINYINT, commercial_risk TINYINT,
                 notes NVARCHAR(MAX));

    -- Scenario (the first scenario of a project is always the preferred one)
    IF @NewScenario = 1
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pricing.scenarios WHERE project_id = @ProjectId)
            SET @ScPreferred = 1;
        INSERT pricing.scenarios (id, project_id, name, notes, is_preferred, archived, fixed_fee_price, created_at, updated_at)
        VALUES (@ScenarioId, @ProjectId, @ScName, @ScNotes, @ScPreferred, @ScArchived, @ScFixedFee, @Now, @Now);
    END
    ELSE
        UPDATE pricing.scenarios
           SET name = @ScName, notes = @ScNotes, archived = @ScArchived, fixed_fee_price = @ScFixedFee, updated_at = @Now
         WHERE id = @ScenarioId;

    SELECT @ScPreferred = is_preferred FROM pricing.scenarios WHERE id = @ScenarioId;

    -- Roster
    DELETE pricing.scenario_resources WHERE scenario_id = @ScenarioId;
    INSERT pricing.scenario_resources (scenario_id, resource_id)
    SELECT DISTINCT @ScenarioId, CONVERT(NVARCHAR(64), value)
      FROM OPENJSON(@Payload, N'$.resource_ids');

    -- Phases + assignments (deleting phases cascades to their assignments)
    DELETE pricing.phases WHERE scenario_id = @ScenarioId;
    INSERT pricing.phases (id, project_id, scenario_id, name, start_date, end_date, sort_order)
    SELECT id, @ProjectId, @ScenarioId, name, start_date, end_date, idx FROM @Phases;

    INSERT pricing.assignments (id, phase_id, resource_id, hours_per_week, vacation_days, billing_rate)
    SELECT LOWER(CONVERT(NVARCHAR(36), NEWID())), p.id, a.resource_id,
           ISNULL(a.hours_per_week, 0), ISNULL(a.vacation_days, 0), ISNULL(a.billing_rate, 0)
      FROM @Phases AS p
     CROSS APPLY OPENJSON(p.assignments)
           WITH (resource_id NVARCHAR(64), hours_per_week DECIMAL(7,2), vacation_days DECIMAL(6,2),
                 billing_rate DECIMAL(12,2)) AS a;

    -- Fee add-ons
    DELETE pricing.scenario_fee_addons WHERE scenario_id = @ScenarioId;
    INSERT pricing.scenario_fee_addons (id, scenario_id, name, fee_type, cost, margin_pct, sort_order)
    SELECT LOWER(CONVERT(NVARCHAR(36), NEWID())), @ScenarioId, ISNULL(f.name, N''), ISNULL(NULLIF(f.fee_type, N''), N'pass_through'),
           ISNULL(f.cost, 0), ISNULL(f.margin_pct, 0), CONVERT(INT, j.[key])
      FROM OPENJSON(@Payload, N'$.fee_addons') AS j
     CROSS APPLY OPENJSON(j.value)
           WITH (name NVARCHAR(200), fee_type NVARCHAR(20), cost DECIMAL(14,2), margin_pct DECIMAL(9,4)) AS f;

    COMMIT TRANSACTION;

    SELECT Result = (
        SELECT project_id = p.id, scenario_id = @ScenarioId, is_preferred = @ScPreferred,
               p.created_by_email, p.created_by_name, p.created_at,
               p.last_edited_by_email, p.last_edited_by_name, p.last_edited_at,
               phase_ids = JSON_QUERY(ISNULL((SELECT id FROM @Phases ORDER BY idx FOR JSON PATH), N'[]'))
          FROM pricing.projects p
         WHERE p.id = @ProjectId
           FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

/* ------------------------------------------------------ Scenario actions --- */

CREATE OR ALTER PROCEDURE pricing.RenameScenario
    @ScenarioId NVARCHAR(64),
    @Name       NVARCHAR(200)
AS
BEGIN
    SET NOCOUNT ON;
    IF NULLIF(LTRIM(RTRIM(@Name)), N'') IS NULL
        THROW 50010, N'Scenario name is required.', 1;
    UPDATE pricing.scenarios SET name = LTRIM(RTRIM(@Name)), updated_at = SYSDATETIMEOFFSET() WHERE id = @ScenarioId;
    IF @@ROWCOUNT = 0
        THROW 50404, N'Scenario not found.', 1;
    SELECT Result = (SELECT id, name, is_preferred, archived, updated_at FROM pricing.scenarios WHERE id = @ScenarioId
                       FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

CREATE OR ALTER PROCEDURE pricing.SetScenarioArchived
    @ScenarioId NVARCHAR(64),
    @Archived   NVARCHAR(5)      -- 'true' / 'false'
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Flag BIT = CASE WHEN LOWER(@Archived) IN (N'1', N'true') THEN 1 ELSE 0 END;
    IF @Flag = 1 AND EXISTS (SELECT 1 FROM pricing.scenarios WHERE id = @ScenarioId AND is_preferred = 1)
        THROW 50020, N'The preferred scenario cannot be archived. Set another scenario as preferred first.', 1;
    UPDATE pricing.scenarios SET archived = @Flag, updated_at = SYSDATETIMEOFFSET() WHERE id = @ScenarioId;
    IF @@ROWCOUNT = 0
        THROW 50404, N'Scenario not found.', 1;
    SELECT Result = (SELECT id, name, is_preferred, archived, updated_at FROM pricing.scenarios WHERE id = @ScenarioId
                       FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

-- Atomic: exactly one preferred scenario per project afterwards.
CREATE OR ALTER PROCEDURE pricing.SetPreferredScenario
    @ScenarioId NVARCHAR(64)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @ProjectId NVARCHAR(64) = (SELECT project_id FROM pricing.scenarios WHERE id = @ScenarioId);
    IF @ProjectId IS NULL
        THROW 50404, N'Scenario not found.', 1;

    BEGIN TRANSACTION;
    UPDATE pricing.scenarios SET is_preferred = 0
     WHERE project_id = @ProjectId AND is_preferred = 1 AND id <> @ScenarioId;
    UPDATE pricing.scenarios SET is_preferred = 1, updated_at = SYSDATETIMEOFFSET()
     WHERE id = @ScenarioId;
    COMMIT TRANSACTION;

    SELECT Result = (SELECT id, name, is_preferred, archived, updated_at FROM pricing.scenarios WHERE id = @ScenarioId
                       FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

/* ------------------------------------------------------- Admin-only ------- */

CREATE OR ALTER PROCEDURE pricing.ListAllResources
AS
BEGIN
    SET NOCOUNT ON;
    IF pricing.IsAdmin() = 0
        THROW 50100, N'Only admins can do this.', 1;
    SELECT Result = ISNULL((
        SELECT id, name, title, role_id, resource_type, cost_rate, active, is_md_approver, is_pm, created_at
          FROM pricing.resources
         ORDER BY name
           FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]');
END;
GO

-- @Payload: { "id": ""|"...", "name", "title", "resource_type": "FTE"|"1099", "role_id",
--             "cost_rate", "active", "is_md_approver", "is_pm" }
CREATE OR ALTER PROCEDURE pricing.SaveResource
    @Payload NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    IF pricing.IsAdmin() = 0
        THROW 50100, N'Only admins can do this.', 1;
    IF @Payload IS NULL OR ISJSON(@Payload) <> 1
        THROW 50001, N'Payload is not valid JSON.', 1;

    DECLARE @Id NVARCHAR(64), @Name NVARCHAR(200), @Title NVARCHAR(200), @Type NVARCHAR(20), @RoleId NVARCHAR(100),
            @Cost DECIMAL(12,2), @Active BIT, @Md BIT, @Pm BIT;
    SELECT @Id = NULLIF(id, N''), @Name = LTRIM(RTRIM(name)), @Title = NULLIF(LTRIM(RTRIM(title)), N''),
           @Type = resource_type, @RoleId = NULLIF(role_id, N''), @Cost = cost_rate,
           @Active = ISNULL(active, 1), @Md = ISNULL(is_md_approver, 0), @Pm = ISNULL(is_pm, 0)
      FROM OPENJSON(@Payload)
           WITH (id NVARCHAR(64), name NVARCHAR(200), title NVARCHAR(200), resource_type NVARCHAR(20),
                 role_id NVARCHAR(100), cost_rate DECIMAL(12,2), active BIT, is_md_approver BIT, is_pm BIT);

    IF NULLIF(@Name, N'') IS NULL
        THROW 50010, N'Name is required.', 1;
    IF @Type NOT IN (N'FTE', N'1099')
        THROW 50011, N'Type must be FTE or 1099.', 1;
    IF @Type = N'FTE'
        SET @Cost = NULL;   -- FTEs always cost at their tier's rate; individual pay is never stored

    IF @Id IS NULL
    BEGIN
        SET @Id = LOWER(CONVERT(NVARCHAR(36), NEWID()));
        INSERT pricing.resources (id, name, title, role_id, resource_type, cost_rate, active, is_md_approver, is_pm)
        VALUES (@Id, @Name, @Title, @RoleId, @Type, @Cost, @Active, @Md, @Pm);
    END
    ELSE
    BEGIN
        UPDATE pricing.resources
           SET name = @Name, title = @Title, role_id = @RoleId, resource_type = @Type, cost_rate = @Cost,
               active = @Active, is_md_approver = @Md, is_pm = @Pm
         WHERE id = @Id;
        IF @@ROWCOUNT = 0
            THROW 50404, N'Team member not found.', 1;
    END;

    SELECT Result = (SELECT id, name, title, role_id, resource_type, cost_rate, active, is_md_approver, is_pm
                       FROM pricing.resources WHERE id = @Id
                        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

CREATE OR ALTER PROCEDURE pricing.SetResourceActive
    @ResourceId NVARCHAR(64),
    @Active     NVARCHAR(5)      -- 'true' / 'false'
AS
BEGIN
    SET NOCOUNT ON;
    IF pricing.IsAdmin() = 0
        THROW 50100, N'Only admins can do this.', 1;
    UPDATE pricing.resources
       SET active = CASE WHEN LOWER(@Active) IN (N'1', N'true') THEN 1 ELSE 0 END
     WHERE id = @ResourceId;
    IF @@ROWCOUNT = 0
        THROW 50404, N'Team member not found.', 1;
    SELECT Result = (SELECT id, active FROM pricing.resources WHERE id = @ResourceId
                       FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

-- @Payload: { "id", "is_new": true|false, "name", "cost_rate", "minimum_rate",
--             "default_rate", "maximum_rate", "sort_order" }
CREATE OR ALTER PROCEDURE pricing.SaveRole
    @Payload NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    IF pricing.IsAdmin() = 0
        THROW 50100, N'Only admins can do this.', 1;
    IF @Payload IS NULL OR ISJSON(@Payload) <> 1
        THROW 50001, N'Payload is not valid JSON.', 1;

    DECLARE @Id NVARCHAR(100), @IsNew BIT, @Name NVARCHAR(200), @Cost DECIMAL(12,2),
            @Min DECIMAL(12,2), @Def DECIMAL(12,2), @Max DECIMAL(12,2), @Sort INT;
    SELECT @Id = NULLIF(id, N''), @IsNew = ISNULL(is_new, 0), @Name = LTRIM(RTRIM(name)), @Cost = ISNULL(cost_rate, 0),
           @Min = ISNULL(minimum_rate, 0), @Def = ISNULL(default_rate, 0), @Max = ISNULL(maximum_rate, 0),
           @Sort = ISNULL(sort_order, 0)
      FROM OPENJSON(@Payload)
           WITH (id NVARCHAR(100), is_new BIT, name NVARCHAR(200), cost_rate DECIMAL(12,2), minimum_rate DECIMAL(12,2),
                 default_rate DECIMAL(12,2), maximum_rate DECIMAL(12,2), sort_order INT);

    IF @Id IS NULL OR NULLIF(@Name, N'') IS NULL
        THROW 50010, N'Tier name is required.', 1;
    IF @Min > @Max
        THROW 50012, N'Minimum bill rate cannot exceed maximum bill rate.', 1;

    IF @IsNew = 1
    BEGIN
        IF EXISTS (SELECT 1 FROM pricing.roles WHERE id = @Id)
            THROW 50013, N'A tier with this name already exists.', 1;
        INSERT pricing.roles (id, name, cost_rate, minimum_rate, default_rate, maximum_rate, sort_order)
        VALUES (@Id, @Name, @Cost, @Min, @Def, @Max, @Sort);
    END
    ELSE
    BEGIN
        UPDATE pricing.roles
           SET name = @Name, cost_rate = @Cost, minimum_rate = @Min, default_rate = @Def,
               maximum_rate = @Max, sort_order = @Sort
         WHERE id = @Id;
        IF @@ROWCOUNT = 0
            THROW 50404, N'Tier not found.', 1;
    END;

    SELECT Result = (SELECT id, name, cost_rate, minimum_rate, default_rate, maximum_rate, sort_order
                       FROM pricing.roles WHERE id = @Id
                        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES);
END;
GO

CREATE OR ALTER PROCEDURE pricing.DeleteRole
    @RoleId NVARCHAR(100)
AS
BEGIN
    SET NOCOUNT ON;
    IF pricing.IsAdmin() = 0
        THROW 50100, N'Only admins can do this.', 1;
    IF EXISTS (SELECT 1 FROM pricing.resources WHERE role_id = @RoleId)
        THROW 50021, N'This tier is still assigned to one or more team members. Reassign them first.', 1;
    DELETE pricing.roles WHERE id = @RoleId;
    SELECT Result = (SELECT deleted = @@ROWCOUNT FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
END;
GO

CREATE OR ALTER PROCEDURE pricing.AddAdmin
    @Email NVARCHAR(256)
AS
BEGIN
    SET NOCOUNT ON;
    IF pricing.IsAdmin() = 0
        THROW 50100, N'Only admins can do this.', 1;
    DECLARE @Clean NVARCHAR(256) = LOWER(LTRIM(RTRIM(@Email)));
    IF @Clean IS NULL OR @Clean NOT LIKE N'%_@_%._%' OR @Clean LIKE N'% %'
        THROW 50014, N'Enter a valid email address.', 1;
    IF NOT EXISTS (SELECT 1 FROM pricing.admins WHERE email = @Clean)
        INSERT pricing.admins (email) VALUES (@Clean);

    SELECT Result = (
        SELECT is_admin = pricing.IsAdmin(),
               admins = JSON_QUERY(ISNULL((SELECT email, name, created_at FROM pricing.admins ORDER BY created_at
                                             FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]'))
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
END;
GO

CREATE OR ALTER PROCEDURE pricing.RemoveAdmin
    @Email NVARCHAR(256)
AS
BEGIN
    SET NOCOUNT ON;
    IF pricing.IsAdmin() = 0
        THROW 50100, N'Only admins can do this.', 1;
    IF (SELECT COUNT(*) FROM pricing.admins) <= 1
        THROW 50015, N'At least one admin must remain.', 1;
    DELETE pricing.admins WHERE email = LOWER(LTRIM(RTRIM(@Email)));

    -- Admins are visible to admins only, so a user who just removed themself gets an empty list.
    DECLARE @StillAdmin BIT = pricing.IsAdmin();
    SELECT Result = (
        SELECT is_admin = @StillAdmin,
               admins = JSON_QUERY(CASE WHEN @StillAdmin = 1 THEN ISNULL((
                            SELECT email, name, created_at FROM pricing.admins ORDER BY created_at
                               FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]') ELSE N'[]' END)
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
END;
GO
