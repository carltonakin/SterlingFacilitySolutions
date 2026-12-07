param(
  [string]$ServerInstance = ".\SQLEXPRESS",
  [string]$DatabaseName = "SterlingFacilitySolutions"
)

$ErrorActionPreference = "Stop"

if ($DatabaseName -notmatch '^[A-Za-z0-9_]+$') {
  throw "DatabaseName may contain only letters, numbers, and underscores."
}

$query = @"
IF DB_ID(N'$DatabaseName') IS NULL
BEGIN
  CREATE DATABASE [$DatabaseName];
END;
SELECT DB_NAME(database_id) AS DatabaseName
FROM sys.databases
WHERE name = N'$DatabaseName';
"@

sqlcmd -S $ServerInstance -E -b -Q $query
if ($LASTEXITCODE -ne 0) {
  throw "Could not create or verify database '$DatabaseName' on '$ServerInstance'."
}
