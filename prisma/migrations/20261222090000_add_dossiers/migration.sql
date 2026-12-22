-- CreateTable
CREATE TABLE "Dossier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "process" TEXT NOT NULL DEFAULT 'CONTRACT',
    "clientId" TEXT NOT NULL,
    "projectId" TEXT,
    "ownerId" TEXT,
    "clientContact" TEXT,
    "eventName" TEXT,
    "eventStart" DATE,
    "eventEnd" DATE,
    "poNumber" TEXT,
    "netAmount" DECIMAL(18,0),
    "vatAmount" DECIMAL(18,0),
    "amount" DECIMAL(18,0),
    "driveFolderUrl" TEXT,
    "blocker" TEXT,
    "note" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "importKey" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Dossier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DossierMilestone" (
    "id" TEXT NOT NULL,
    "dossierId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "doneOn" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DossierMilestone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DossierInvoice" (
    "id" TEXT NOT NULL,
    "dossierId" TEXT NOT NULL,
    "number" TEXT,
    "issuedOn" DATE,
    "amount" DECIMAL(18,0) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DossierInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DossierReceipt" (
    "id" TEXT NOT NULL,
    "dossierId" TEXT NOT NULL,
    "receivedOn" DATE,
    "amount" DECIMAL(18,0) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DossierReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DossierFile" (
    "id" TEXT NOT NULL,
    "dossierId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "uploaderId" TEXT,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA,
    "driveFileId" TEXT,
    "driveSyncStartedAt" TIMESTAMP(3),
    "url" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DossierFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Dossier_poNumber_key" ON "Dossier"("poNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Dossier_importKey_key" ON "Dossier"("importKey");

-- CreateIndex
CREATE INDEX "Dossier_clientId_eventName_idx" ON "Dossier"("clientId", "eventName");

-- CreateIndex
CREATE INDEX "Dossier_projectId_idx" ON "Dossier"("projectId");

-- CreateIndex
CREATE INDEX "Dossier_ownerId_idx" ON "Dossier"("ownerId");

-- CreateIndex
CREATE INDEX "Dossier_createdById_idx" ON "Dossier"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "DossierMilestone_dossierId_step_key" ON "DossierMilestone"("dossierId", "step");

-- CreateIndex
CREATE INDEX "DossierInvoice_dossierId_idx" ON "DossierInvoice"("dossierId");

-- CreateIndex
CREATE INDEX "DossierReceipt_dossierId_idx" ON "DossierReceipt"("dossierId");

-- CreateIndex
CREATE INDEX "DossierFile_dossierId_idx" ON "DossierFile"("dossierId");

-- CreateIndex
CREATE INDEX "DossierFile_uploaderId_idx" ON "DossierFile"("uploaderId");

-- AddForeignKey
ALTER TABLE "Dossier" ADD CONSTRAINT "Dossier_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dossier" ADD CONSTRAINT "Dossier_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dossier" ADD CONSTRAINT "Dossier_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dossier" ADD CONSTRAINT "Dossier_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DossierMilestone" ADD CONSTRAINT "DossierMilestone_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "Dossier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DossierInvoice" ADD CONSTRAINT "DossierInvoice_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "Dossier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DossierReceipt" ADD CONSTRAINT "DossierReceipt_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "Dossier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DossierFile" ADD CONSTRAINT "DossierFile_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "Dossier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DossierFile" ADD CONSTRAINT "DossierFile_uploaderId_fkey" FOREIGN KEY ("uploaderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

