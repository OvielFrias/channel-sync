-- CreateIndex
CREATE INDEX "Dataset_userId_createdAt_id_idx" ON "Dataset"("userId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "AnalysisJob_userId_createdAt_id_idx" ON "AnalysisJob"("userId", "createdAt", "id");
