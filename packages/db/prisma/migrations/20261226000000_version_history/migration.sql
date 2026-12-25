-- CreateEnum
CREATE TYPE "VersionKind" AS ENUM ('AUTO', 'MANUAL', 'BEFORE_RESTORE');

-- AlterTable
ALTER TABLE "BoardVersion" ADD COLUMN     "contributors" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "kind" "VersionKind" NOT NULL DEFAULT 'AUTO',
ADD COLUMN     "lastUpdateId" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "objectCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "restoredTo" TIMESTAMP(3),
ADD COLUMN     "vector" BYTEA;
