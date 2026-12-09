/* =============================================================================
   Thrivence Pricing Tool -- SQL database in Microsoft Fabric
   03_security.sql : who can do what (run after 02_procedures.sql)
   -----------------------------------------------------------------------------
   App users get EXECUTE on the pricing schema and nothing else. Because the
   tables and procedures share an owner (dbo), ownership chaining lets the
   procedures read and write the tables while users themselves cannot SELECT,
   INSERT, UPDATE or DELETE any table directly, even with their own token.

   Admin rights (Team Members, Tiers & Rate Bands, Admin Access) are not a
   database role: they come from the pricing.admins table and are checked
   inside each admin procedure. Manage them from the app's Admin tab.
   ============================================================================= */

IF DATABASE_PRINCIPAL_ID(N'pricing_app_user') IS NULL
    CREATE ROLE pricing_app_user;
GO
GRANT EXECUTE ON SCHEMA::pricing TO pricing_app_user;
GO

/* ---- Run these once, with your values -------------------------------------

-- 1. Add the Entra ID security group whose members may use the tool. Use the
--    group's exact display name.
CREATE USER [Pricing Tool Users] FROM EXTERNAL PROVIDER;
ALTER ROLE pricing_app_user ADD MEMBER [Pricing Tool Users];

-- 2. Only if you are NOT migrating the admins list from Supabase: make
--    yourself the first admin. Use the address SUSER_SNAME() returns for you
--    (check with: SELECT LOWER(SUSER_SNAME());).
INSERT pricing.admins (email, name) VALUES (N'you@thrivence.com', N'Your Name');

---------------------------------------------------------------------------- */
