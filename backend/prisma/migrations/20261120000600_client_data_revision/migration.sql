-- Advanced whenever a client's source data is removed; guards Business Health reads and writes.
ALTER TABLE "Client" ADD COLUMN "dataRevision" INTEGER NOT NULL DEFAULT 0;
