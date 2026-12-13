-- Dự án ghim trên thanh bên của từng người.
ALTER TABLE "User" ADD COLUMN "pinnedProjectIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
