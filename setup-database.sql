-- Run this once against your MySQL server before starting the app, e.g.:
--   mysql -u root -p < setup-database.sql
--
-- It only creates the empty database. All tables (users, documents,
-- document_versions, audit_logs, system_config) are created automatically
-- by server.js on startup, and demo users/documents are seeded the first
-- time it runs against an empty database.

CREATE DATABASE IF NOT EXISTS edmrs
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
