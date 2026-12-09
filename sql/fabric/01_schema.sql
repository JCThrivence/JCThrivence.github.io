/* =============================================================================
   Thrivence Pricing Tool -- SQL database in Microsoft Fabric
   01_schema.sql : tables (run first; safe to re-run)
   -----------------------------------------------------------------------------
   Mirrors the Supabase tables and column names the app already uses, so the
   app logic and the data migration map one-to-one.

   IDs are NVARCHAR(64). New rows get a lowercase GUID (same format as
   Supabase's uuid), and migrated rows keep their existing IDs whatever their
   original type was (uuid, bigint or text), so no foreign key has to be
   remapped during migration.

   Timestamps are DATETIMEOFFSET so JSON sent to the browser carries the UTC
   offset (e.g. 2026-12-09T13:00:00+00:00), like Supabase's timestamptz.

   Differences from Supabase:
   - project_resources (legacy v1 mirror) is now a VIEW derived from each
     project's preferred scenario instead of a table the app writes to.
   ============================================================================= */

IF SCHEMA_ID(N'pricing') IS NULL
    EXEC(N'CREATE SCHEMA pricing AUTHORIZATION dbo;');
GO

/* ---------------------------------------------------------- Reference data -- */

IF OBJECT_ID(N'pricing.roles', N'U') IS NULL
CREATE TABLE pricing.roles
(
    id            NVARCHAR(100)  NOT NULL CONSTRAINT PK_roles PRIMARY KEY,
    name          NVARCHAR(200)  NOT NULL,
    cost_rate     DECIMAL(12,2)  NULL,
    minimum_rate  DECIMAL(12,2)  NOT NULL CONSTRAINT DF_roles_minimum_rate DEFAULT (0),
    default_rate  DECIMAL(12,2)  NOT NULL CONSTRAINT DF_roles_default_rate DEFAULT (0),
    maximum_rate  DECIMAL(12,2)  NOT NULL CONSTRAINT DF_roles_maximum_rate DEFAULT (0),
    sort_order    INT            NOT NULL CONSTRAINT DF_roles_sort_order   DEFAULT (0)
);
GO

IF OBJECT_ID(N'pricing.resources', N'U') IS NULL
CREATE TABLE pricing.resources
(
    id              NVARCHAR(64)   NOT NULL CONSTRAINT PK_resources PRIMARY KEY
                                   CONSTRAINT DF_resources_id DEFAULT (LOWER(CONVERT(NVARCHAR(36), NEWID()))),
    name            NVARCHAR(200)  NOT NULL,
    title           NVARCHAR(200)  NULL,
    role_id         NVARCHAR(100)  NULL CONSTRAINT FK_resources_roles REFERENCES pricing.roles (id),
    resource_type   NVARCHAR(20)   NULL,          -- 'FTE' | '1099'
    cost_rate       DECIMAL(12,2)  NULL,          -- 1099 contractors only; FTEs use the tier's rate
    active          BIT            NOT NULL CONSTRAINT DF_resources_active         DEFAULT (1),
    is_md_approver  BIT            NOT NULL CONSTRAINT DF_resources_is_md_approver DEFAULT (0),
    is_pm           BIT            NOT NULL CONSTRAINT DF_resources_is_pm          DEFAULT (0),
    created_at      DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_resources_created_at  DEFAULT (SYSDATETIMEOFFSET())
);
GO

IF OBJECT_ID(N'pricing.clients', N'U') IS NULL
CREATE TABLE pricing.clients
(
    id          NVARCHAR(64)   NOT NULL CONSTRAINT PK_clients PRIMARY KEY
                               CONSTRAINT DF_clients_id DEFAULT (LOWER(CONVERT(NVARCHAR(36), NEWID()))),
    name        NVARCHAR(200)  NOT NULL,
    created_at  DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_clients_created_at DEFAULT (SYSDATETIMEOFFSET())
);
GO

IF OBJECT_ID(N'pricing.admins', N'U') IS NULL
CREATE TABLE pricing.admins
(
    email       NVARCHAR(256)  NOT NULL CONSTRAINT PK_admins PRIMARY KEY,   -- stored lowercase
    name        NVARCHAR(200)  NULL,
    created_at  DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_admins_created_at DEFAULT (SYSDATETIMEOFFSET())
);
GO

/* ---------------------------------------------------------------- Projects -- */

IF OBJECT_ID(N'pricing.projects', N'U') IS NULL
CREATE TABLE pricing.projects
(
    id                    NVARCHAR(64)   NOT NULL CONSTRAINT PK_projects PRIMARY KEY,
    name                  NVARCHAR(300)  NOT NULL CONSTRAINT DF_projects_name DEFAULT (N''),
    client                NVARCHAR(200)  NULL,      -- legacy free-text client name
    client_id             NVARCHAR(64)   NULL CONSTRAINT FK_projects_clients REFERENCES pricing.clients (id),
    description           NVARCHAR(MAX)  NULL,
    project_type          NVARCHAR(30)   NOT NULL CONSTRAINT DF_projects_project_type DEFAULT (N'time_materials'),
    target_revenue        DECIMAL(14,2)  NULL,
    target_margin         DECIMAL(6,2)   NULL,
    notes                 NVARCHAR(MAX)  NULL,
    md_resource_id        NVARCHAR(64)   NULL CONSTRAINT FK_projects_md REFERENCES pricing.resources (id),
    pm_resource_id        NVARCHAR(64)   NULL CONSTRAINT FK_projects_pm REFERENCES pricing.resources (id),
    created_by_email      NVARCHAR(256)  NULL,
    created_by_name       NVARCHAR(200)  NULL,
    created_at            DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_projects_created_at DEFAULT (SYSDATETIMEOFFSET()),
    last_edited_by_email  NVARCHAR(256)  NULL,
    last_edited_by_name   NVARCHAR(200)  NULL,
    last_edited_at        DATETIMEOFFSET(0) NULL,
    updated_at            DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_projects_updated_at DEFAULT (SYSDATETIMEOFFSET())
);
GO

IF OBJECT_ID(N'pricing.complexity_assessments', N'U') IS NULL
CREATE TABLE pricing.complexity_assessments
(
    project_id                NVARCHAR(64)  NOT NULL CONSTRAINT PK_complexity_assessments PRIMARY KEY
                              CONSTRAINT FK_assess_projects REFERENCES pricing.projects (id) ON DELETE CASCADE,
    scope_ambiguity           TINYINT NULL CONSTRAINT CK_assess_scope       CHECK (scope_ambiguity          BETWEEN 1 AND 5),
    stakeholder_complexity    TINYINT NULL CONSTRAINT CK_assess_stakeholder CHECK (stakeholder_complexity   BETWEEN 1 AND 5),
    staffing_risk             TINYINT NULL CONSTRAINT CK_assess_staffing    CHECK (staffing_risk            BETWEEN 1 AND 5),
    timeline_pressure         TINYINT NULL CONSTRAINT CK_assess_timeline    CHECK (timeline_pressure        BETWEEN 1 AND 5),
    data_system_dependencies  TINYINT NULL CONSTRAINT CK_assess_data        CHECK (data_system_dependencies BETWEEN 1 AND 5),
    commercial_risk           TINYINT NULL CONSTRAINT CK_assess_commercial  CHECK (commercial_risk          BETWEEN 1 AND 5),
    notes                     NVARCHAR(MAX) NULL,
    updated_at                DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_assess_updated_at DEFAULT (SYSDATETIMEOFFSET())
);
GO

IF OBJECT_ID(N'pricing.scenarios', N'U') IS NULL
CREATE TABLE pricing.scenarios
(
    id               NVARCHAR(64)   NOT NULL CONSTRAINT PK_scenarios PRIMARY KEY,
    project_id       NVARCHAR(64)   NOT NULL CONSTRAINT FK_scenarios_projects REFERENCES pricing.projects (id) ON DELETE CASCADE,
    name             NVARCHAR(200)  NOT NULL,
    notes            NVARCHAR(MAX)  NULL,
    is_preferred     BIT            NOT NULL CONSTRAINT DF_scenarios_is_preferred DEFAULT (0),
    archived         BIT            NOT NULL CONSTRAINT DF_scenarios_archived     DEFAULT (0),
    fixed_fee_price  DECIMAL(14,2)  NULL,
    created_at       DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_scenarios_created_at DEFAULT (SYSDATETIMEOFFSET()),
    updated_at       DATETIMEOFFSET(0) NOT NULL CONSTRAINT DF_scenarios_updated_at DEFAULT (SYSDATETIMEOFFSET())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_scenarios_project' AND object_id = OBJECT_ID(N'pricing.scenarios'))
    CREATE INDEX IX_scenarios_project ON pricing.scenarios (project_id);
GO

IF OBJECT_ID(N'pricing.scenario_resources', N'U') IS NULL
CREATE TABLE pricing.scenario_resources
(
    scenario_id  NVARCHAR(64) NOT NULL CONSTRAINT FK_scenres_scenarios REFERENCES pricing.scenarios (id) ON DELETE CASCADE,
    resource_id  NVARCHAR(64) NOT NULL CONSTRAINT FK_scenres_resources REFERENCES pricing.resources (id),
    CONSTRAINT PK_scenario_resources PRIMARY KEY (scenario_id, resource_id)
);
GO

IF OBJECT_ID(N'pricing.phases', N'U') IS NULL
CREATE TABLE pricing.phases
(
    id           NVARCHAR(64)   NOT NULL CONSTRAINT PK_phases PRIMARY KEY,
    project_id   NVARCHAR(64)   NOT NULL CONSTRAINT FK_phases_projects  REFERENCES pricing.projects (id),
    scenario_id  NVARCHAR(64)   NOT NULL CONSTRAINT FK_phases_scenarios REFERENCES pricing.scenarios (id) ON DELETE CASCADE,
    name         NVARCHAR(200)  NOT NULL CONSTRAINT DF_phases_name DEFAULT (N''),
    start_date   DATE           NULL,
    end_date     DATE           NULL,
    sort_order   INT            NOT NULL CONSTRAINT DF_phases_sort_order DEFAULT (0)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_phases_scenario' AND object_id = OBJECT_ID(N'pricing.phases'))
    CREATE INDEX IX_phases_scenario ON pricing.phases (scenario_id, sort_order);
GO

IF OBJECT_ID(N'pricing.assignments', N'U') IS NULL
CREATE TABLE pricing.assignments
(
    id              NVARCHAR(64)   NOT NULL CONSTRAINT PK_assignments PRIMARY KEY,
    phase_id        NVARCHAR(64)   NOT NULL CONSTRAINT FK_assignments_phases    REFERENCES pricing.phases (id) ON DELETE CASCADE,
    resource_id     NVARCHAR(64)   NOT NULL CONSTRAINT FK_assignments_resources REFERENCES pricing.resources (id),
    hours_per_week  DECIMAL(7,2)   NOT NULL CONSTRAINT DF_assignments_hours    DEFAULT (0),
    vacation_days   DECIMAL(6,2)   NOT NULL CONSTRAINT DF_assignments_vacation DEFAULT (0),
    billing_rate    DECIMAL(12,2)  NOT NULL CONSTRAINT DF_assignments_rate     DEFAULT (0)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_assignments_phase' AND object_id = OBJECT_ID(N'pricing.assignments'))
    CREATE INDEX IX_assignments_phase ON pricing.assignments (phase_id);
GO

IF OBJECT_ID(N'pricing.scenario_fee_addons', N'U') IS NULL
CREATE TABLE pricing.scenario_fee_addons
(
    id           NVARCHAR(64)   NOT NULL CONSTRAINT PK_scenario_fee_addons PRIMARY KEY,
    scenario_id  NVARCHAR(64)   NOT NULL CONSTRAINT FK_feeaddons_scenarios REFERENCES pricing.scenarios (id) ON DELETE CASCADE,
    name         NVARCHAR(200)  NOT NULL CONSTRAINT DF_feeaddons_name DEFAULT (N''),
    fee_type     NVARCHAR(20)   NOT NULL CONSTRAINT DF_feeaddons_type DEFAULT (N'pass_through'),  -- pass_through | discount | markup
    cost         DECIMAL(14,2)  NOT NULL CONSTRAINT DF_feeaddons_cost DEFAULT (0),
    margin_pct   DECIMAL(9,4)   NOT NULL CONSTRAINT DF_feeaddons_pct  DEFAULT (0),
    sort_order   INT            NOT NULL CONSTRAINT DF_feeaddons_sort DEFAULT (0)
);
GO

/* ------------------------------------------------------------ Legacy view -- */
/* v1 "project team": the roster of each project's preferred scenario. */
CREATE OR ALTER VIEW pricing.project_resources
AS
SELECT s.project_id, sr.resource_id
  FROM pricing.scenarios s
  JOIN pricing.scenario_resources sr ON sr.scenario_id = s.id
 WHERE s.is_preferred = 1;
GO
