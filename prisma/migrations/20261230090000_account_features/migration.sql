-- Tính năng mới bật theo từng tài khoản. Mặc định tắt; Admin hiện có được bật sẵn.
ALTER TABLE "User" ADD COLUMN "enabledFeatures" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "User" SET "enabledFeatures" = ARRAY['WORKLOAD', 'COSTFLOW', 'AI']::TEXT[] WHERE "role" = 'ADMIN';
