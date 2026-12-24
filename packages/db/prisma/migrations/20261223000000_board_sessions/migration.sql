CREATE TABLE "BoardSession" (
    "boardId" TEXT NOT NULL,
    "session" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardSession_pkey" PRIMARY KEY ("boardId","session")
);

CREATE INDEX "BoardSession_userId_idx" ON "BoardSession"("userId");

ALTER TABLE "BoardSession" ADD CONSTRAINT "BoardSession_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BoardSession" ADD CONSTRAINT "BoardSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
