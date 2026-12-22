import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from "@nestjs/common"
import { DuplicateStrategy, ImportJobStatus, Prisma } from "@prisma/client"
import { resolveImportSurveyId } from "@workspace/types"
import { Queue } from "bullmq"
import ExcelJS from "exceljs"
import { randomUUID } from "node:crypto"

import { AuditService } from "../audit/audit.service"
import {
  closeRedisConnection,
  createBullMqConnection,
} from "../common/redis.client"
import type { AuthUser } from "../auth/auth.decorators"
import { PrismaService } from "../prisma/prisma.service"
import { StorageService } from "../storage/storage.service"
import { computeDataQuality, parseFloorsRaw } from "../surveys/floors.util"
import {
  diffSurveyChanges,
  surveyToAuditSnapshot,
} from "../surveys/survey-audit.util"
import { getUlbCode } from "../surveys/survey-id.util"
import {
  cell,
  extractWardNumber,
  normalizeParcelNo,
  normalizePropertyNo,
  parseBool,
  parseNumber,
  parseSurveyedAt,
} from "./column-maps"
import {
  countNonEmptyDataRows,
  describeWorkbookHeaderFailure,
  importErrorsToCsv,
  importErrorSurveyId,
  parseDhanauraRow,
  readRowStrings,
  resolveWorkbookLayout,
  type WorkbookHeaderFailure,
  type WorkbookLayout,
} from "./dhanaura-gis-map"
import {
  planDhanauraImport,
  type DhanauraImportPlan,
  type PlanInput,
} from "./dhanaura-import-plan"
import {
  orphanSurveyWhere,
  shouldPruneOrphanCount,
  shouldReconcileWardAfterImport,
} from "./import-reconcile"
import {
  buildSurveyExportFilename,
  buildSurveyExportWorkbook,
  detectExportPreset,
  type SurveyExportRecord,
} from "./survey-excel-export"

@Injectable()
export class ImportsService implements OnModuleDestroy {
  private readonly logger = new Logger(ImportsService.name)
  private queue: Queue | null = null
  private connection: ReturnType<typeof createBullMqConnection> | null = null

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService
  ) {
    try {
      this.connection = createBullMqConnection()
      this.queue = new Queue("survey-import", { connection: this.connection })
    } catch (err) {
      this.logger.warn(
        `BullMQ queue unavailable: ${
          err instanceof Error ? err.message : String(err)
        }`
      )
    }
  }

  async onModuleDestroy() {
    await this.queue?.close().catch(() => undefined)
    if (!this.connection) return
    const current = this.connection
    this.connection = null
    await closeRedisConnection(current)
  }

  async createUpload(
    file: Express.Multer.File,
    user: AuthUser,
    duplicateStrategy: DuplicateStrategy = "UPDATE"
  ) {
    assertImportFile(file)
    // The stored name carries no path characters from the uploaded one.
    const safeName = file.originalname.replace(/[\\/:*?"<>|\p{Cc}]+/gu, "_")
    const objectKey = `imports/${Date.now()}-${safeName}`
    await this.storage.putObject(objectKey, file.buffer, file.mimetype)

    const workbook = await readWorkbook(file.buffer)
    const layout = resolveWorkbookLayout(workbook)
    if (!layout) {
      throwImportHeaderFailure(
        this.logger,
        describeWorkbookHeaderFailure(workbook)
      )
    }
    if (layout.missingRequired.length > 0) {
      const failure = describeWorkbookHeaderFailure(workbook)
      throwImportHeaderFailure(this.logger, {
        ...failure,
        message: `Missing required columns: ${layout.missingRequired.join(", ")}`,
        missingRequired: layout.missingRequired,
        unrecognizedHeaders: layout.unmappedColumns,
        selectedSheet: layout.sheet.name,
        headerRowNumber: layout.headerRowNumber,
        normalizedHeaders: layout.headers.map((header) =>
          header.normalize("NFC")
        ),
      })
    }
    const dataRows = countNonEmptyDataRows(layout.sheet, layout)
    if (dataRows === 0) {
      throw new BadRequestException("Workbook has no usable survey data")
    }

    const job = await this.prisma.importJob.create({
      data: {
        fileName: file.originalname,
        fileSize: file.size,
        objectKey,
        status: ImportJobStatus.READY,
        mappingPreset: layout.preset,
        columnMapping: layoutSummary(layout),
        duplicateStrategy,
        createdById: user.id,
        totalRows: dataRows,
      },
    })

    await this.audit.log({
      action: "SURVEY_IMPORT_UPLOADED",
      entity: "ImportJob",
      entityId: job.id,
      actorId: user.id,
      newValue: { fileName: job.fileName, fileSize: job.fileSize, dataRows },
    })
    return job
  }

  async start(jobId: string) {
    const job = await this.prisma.importJob.findUnique({ where: { id: jobId } })
    if (!job) throw new NotFoundException("Import job not found")

    // Only the first of two clicks starts the import. A run whose server stopped
    // half way can be started again after 20 minutes; nothing of it was saved.
    const started = await this.prisma.importJob.updateMany({
      where: {
        id: jobId,
        OR: [
          { status: ImportJobStatus.READY },
          { status: ImportJobStatus.FAILED },
          {
            status: ImportJobStatus.PROCESSING,
            startedAt: { lt: new Date(Date.now() - 20 * 60_000) },
          },
        ],
      },
      data: { status: ImportJobStatus.PROCESSING, startedAt: new Date() },
    })
    if (started.count === 0) {
      throw new ConflictException({
        code: "IMPORT_ALREADY_STARTED",
        message:
          "This file has already been imported or is being imported now. Upload it again to run it once more.",
      })
    }

    if (this.queue) {
      await this.queue.add("process", { jobId }, { removeOnComplete: 100 })
    } else {
      // Fallback: process inline when Redis is down
      await this.processJob(jobId)
    }

    return this.getJob(jobId)
  }

  async getJob(jobId: string) {
    const job = await this.prisma.importJob.findUnique({
      where: { id: jobId },
      include: { errors: { take: 100, orderBy: { rowNumber: "asc" } } },
    })
    if (!job) throw new NotFoundException("Import job not found")
    return job
  }

  async errorsCsv(jobId: string) {
    const job = await this.prisma.importJob.findUnique({
      where: { id: jobId },
      select: { id: true },
    })
    if (!job) throw new NotFoundException("Import job not found")
    const errors = await this.prisma.importError.findMany({
      where: { importJobId: jobId },
      orderBy: [{ rowNumber: "asc" }, { field: "asc" }],
      select: {
        rowNumber: true,
        surveyId: true,
        field: true,
        severity: true,
        message: true,
      },
    })
    return importErrorsToCsv(errors)
  }

  async list(
    page = 1,
    pageSize = 20,
    filters?: { status?: string; q?: string }
  ) {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1
    const safeSize =
      Number.isFinite(pageSize) && pageSize > 0
        ? Math.min(100, Math.floor(pageSize))
        : 20

    const where: Prisma.ImportJobWhereInput = {}
    const status = filters?.status?.trim()
    if (status) {
      if (!Object.values(ImportJobStatus).includes(status as ImportJobStatus)) {
        throw new BadRequestException("Invalid import status")
      }
      where.status = status as ImportJobStatus
    }
    const q = filters?.q?.trim()
    if (q) {
      where.fileName = { contains: q, mode: "insensitive" }
    }

    const [total, items] = await this.prisma.$transaction([
      this.prisma.importJob.count({ where }),
      this.prisma.importJob.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (safePage - 1) * safeSize,
        take: safeSize,
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
        },
      }),
    ])
    return {
      items,
      meta: {
        page: safePage,
        pageSize: safeSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / safeSize)),
      },
    }
  }

  async reprocessJob(jobId: string, duplicateStrategy: DuplicateStrategy) {
    await this.prisma.importJob.update({
      where: { id: jobId },
      data: {
        duplicateStrategy,
        status: ImportJobStatus.PROCESSING,
        startedAt: new Date(),
        completedAt: null,
        processedRows: 0,
        successRows: 0,
        failedRows: 0,
        skippedRows: 0,
        insertedRows: 0,
        updatedRows: 0,
        warningRows: 0,
      },
    })
    await this.prisma.importError.deleteMany({ where: { importJobId: jobId } })
    return this.processJob(jobId)
  }

  async processJob(jobId: string) {
    const job = await this.prisma.importJob.findUniqueOrThrow({
      where: { id: jobId },
    })
    if (!job.objectKey) throw new Error("Missing object key")

    const buffer = await this.storage.getObject(job.objectKey)
    let workbook: ExcelJS.Workbook
    try {
      workbook = await readWorkbook(buffer)
    } catch (err) {
      return this.failJob(
        job.id,
        err instanceof Error ? err.message : "Workbook could not be read"
      )
    }
    const layout = resolveWorkbookLayout(workbook)
    if (!layout) {
      const failure = describeWorkbookHeaderFailure(workbook)
      this.logger.warn(
        `Import ${job.id} header failure sheet=${failure.selectedSheet} headerRow=${failure.headerRowNumber} missing=${failure.missingRequired.join("|")}`
      )
      return this.failJob(job.id, failure.message)
    }
    if (layout.missingRequired.length > 0) {
      this.logger.warn(
        `Import ${job.id} missing columns sheet=${layout.sheet.name} headerRow=${layout.headerRowNumber} missing=${layout.missingRequired.join("|")}`
      )
      return this.failJob(
        job.id,
        `Missing required columns: ${layout.missingRequired.join(", ")}`
      )
    }
    const { sheet } = layout
    const { preset, map } = layout
    if (job.mappingPreset !== preset) {
      await this.prisma.importJob.update({
        where: { id: jobId },
        data: { mappingPreset: preset, columnMapping: layoutSummary(layout) },
      })
    }

    if (layout.dhanauraMap) {
      return this.processDhanauraJob(job, layout)
    }
    const columnCount = layout.columnCount
    const wards = await this.prisma.ward.findMany()
    const wardByNumber = new Map(wards.map((w) => [w.number, w]))

    let success = 0
    let failed = 0
    let skipped = 0
    let inserted = 0
    let updated = 0
    let processed = 0
    let pruned = 0
    const touchedSurveyIds = new Set<string>()
    const wardIdsSeen = new Set<string>()

    for (
      let rowNumber = layout.headerRowNumber + 1;
      rowNumber <= sheet.rowCount;
      rowNumber++
    ) {
      const excelRow = sheet.getRow(rowNumber)
      const values: unknown[] = []
      for (let col = 1; col <= columnCount; col++) {
        values[col - 1] = excelRow.getCell(col).value
      }

      const rawSurveyId = cell(values, map.surveyId)
      const blankRow = values.every((_, index) => !cell(values, index))
      if (blankRow) continue
      processed++

      try {
        const wardName = cell(values, map.wardName)
        const wardNumber = extractWardNumber(wardName, rawSurveyId)
        const ward = wardNumber ? wardByNumber.get(wardNumber) : undefined
        if (!ward) {
          throw new Error(`Ward not found for ${wardName || rawSurveyId}`)
        }

        const mobileRaw = cell(values, map.mobile)
        const mobile = !mobileRaw || mobileRaw === "0" ? "" : mobileRaw
        const floorsRaw = cell(values, map.floorsRaw)
        const floors = parseFloorsRaw(floorsRaw)
        const plotAreaSqFt = parseNumber(cell(values, map.plotAreaSqFt))
        const plotAreaSqMeter = parseNumber(cell(values, map.plotAreaSqMeter))
        const plinthAreaSqFt = parseNumber(cell(values, map.plinthAreaSqFt))
        const plinthAreaSqMeter = parseNumber(
          cell(values, map.plinthAreaSqMeter)
        )
        const totalBuiltUpAreaSqFt = parseNumber(
          cell(values, map.totalBuiltUpAreaSqFt)
        )
        const totalBuiltUpAreaSqMeter = parseNumber(
          cell(values, map.totalBuiltUpAreaSqMeter)
        )
        const excelParcelRaw = cell(values, map.parcelNo)
        const excelPropertyRaw = cell(values, map.propertyNo)
        const parcelNo = normalizeParcelNo(excelParcelRaw, rawSurveyId)
        const propertyNo = normalizePropertyNo(excelPropertyRaw, rawSurveyId)
        if (!rawSurveyId && (!parcelNo || !propertyNo)) {
          throw new Error(
            "Survey Id is missing and parcel and property numbers are required"
          )
        }
        const surveyId = resolveImportSurveyId(
          rawSurveyId,
          ward.number,
          parcelNo ?? "",
          propertyNo ?? "",
          getUlbCode()
        )

        const payload = {
          surveyId,
          wardId: ward.id,
          surveyedAt: parseSurveyedAt(cell(values, map.surveyedAt)),
          ownerName: cell(values, map.ownerName) || null,
          ownerFatherName: cell(values, map.ownerFatherName) || null,
          mobile: mobile || null,
          isSlum: parseBool(cell(values, map.isSlum)) ?? false,
          remark: cell(values, map.remark) || null,
          parcelNo,
          propertyNo,
          electricityId: cell(values, map.electricityId) || null,
          khasraNo: cell(values, map.khasraNo) || null,
          registryNo: cell(values, map.registryNo) || null,
          constructedDate: cell(values, map.constructedDate) || null,
          respondentName: cell(values, map.respondentName) || null,
          respondentRelationship:
            cell(values, map.respondentRelationship) || null,
          city: cell(values, map.city) || null,
          pincode: cell(values, map.pincode) || null,
          houseNo: cell(values, map.houseNo) || null,
          streetName: cell(values, map.streetName) || null,
          locality: cell(values, map.locality) || null,
          colony: cell(values, map.colony) || null,
          presentHouseNo: cell(values, map.presentHouseNo) || null,
          presentStreetName: cell(values, map.presentStreetName) || null,
          presentLocality: cell(values, map.presentLocality) || null,
          presentColony: cell(values, map.presentColony) || null,
          presentCity: cell(values, map.presentCity) || null,
          presentPincode: cell(values, map.presentPincode) || null,
          isSameAsProperty: parseBool(cell(values, map.isSameAsProperty)),
          taxRateZone: cell(values, map.taxRateZone) || null,
          propertyOwnership: cell(values, map.propertyOwnership) || null,
          propertyType: cell(values, map.propertyType) || null,
          propertyUse: cell(values, map.propertyUse) || null,
          commercial: cell(values, map.commercial) || null,
          yearOfConstruction: cell(values, map.yearOfConstruction) || null,
          exemptionType: cell(values, map.exemptionType) || null,
          exemptionApplicable: parseBool(cell(values, map.exemptionApplicable)),
          situation: cell(values, map.situation) || null,
          roadType: cell(values, map.roadType) || null,
          floorsRaw: floorsRaw || null,
          plotAreaSqFt,
          plotAreaSqMeter,
          plinthAreaSqFt,
          plinthAreaSqMeter,
          totalBuiltUpAreaSqFt,
          totalBuiltUpAreaSqMeter,
          hasMunicipalWaterSupply: parseBool(
            cell(values, map.hasMunicipalWaterSupply)
          ),
          hasAlternateWater: parseBool(cell(values, map.hasAlternateWater)),
          waterSourceType: cell(values, map.waterSourceType) || null,
          totalWaterConnections: parseNumber(
            cell(values, map.totalWaterConnections)
          ),
          waterConnectionIdType:
            cell(values, map.waterConnectionIdType) || null,
          toiletType: cell(values, map.toiletType) || null,
          hasMunicipalWasteService: parseBool(
            cell(values, map.hasMunicipalWasteService)
          ),
          ownerAadhaar: cell(values, map.ownerAadhaar) || null,
          dataQualityStatus: computeDataQuality({
            mobile,
            propertyNo,
            parcelNo,
            plotAreaSqFt,
            totalBuiltUpAreaSqFt,
          }),
          importJobId: job.id,
          status: "ACTIVE" as const,
        }

        const existing = await this.findImportDuplicate({
          surveyId,
          rawSurveyId,
          wardId: ward.id,
          parcelNo,
          propertyNo,
        })

        if (existing) {
          const isSoftDeleted = existing.deletedAt != null
          if (job.duplicateStrategy === "SKIP" && !isSoftDeleted) {
            skipped++
            success++
            touchedSurveyIds.add(existing.id)
            wardIdsSeen.add(ward.id)
            continue
          }
          // UPDATE strategy, or soft-deleted row (must revive — surveyId is still unique).
          if (job.duplicateStrategy === "UPDATE" || isSoftDeleted) {
            const beforeAudit = surveyToAuditSnapshot(
              existing as unknown as Record<string, unknown>
            )
            const updatedSurvey = await this.prisma.$transaction(async (tx) => {
              await tx.surveyFloor.deleteMany({
                where: { surveyId: existing.id },
              })
              return tx.survey.update({
                where: { id: existing.id },
                data: {
                  ...payload,
                  deletedAt: null,
                  status: "ACTIVE",
                  floors: {
                    create: floors.map((f) => ({
                      floorLabel: f.floorLabel,
                      areaSqFt: f.areaSqFt,
                      areaSqMeter: f.areaSqMeter,
                      usageType: f.usageType,
                      usageFactor: f.usageFactor,
                      buildingType: f.buildingType,
                      sortOrder: f.sortOrder,
                      rawSegment: f.rawSegment,
                    })),
                  },
                },
              })
            })
            const afterAudit = surveyToAuditSnapshot(
              updatedSurvey as unknown as Record<string, unknown>
            )
            const auditDiff = diffSurveyChanges(beforeAudit, afterAudit)
            if (auditDiff.changes.length > 0) {
              await this.audit.log({
                action: "SURVEY_UPDATED",
                entity: "Survey",
                entityId: existing.id,
                actorId: job.createdById ?? undefined,
                newValue: {
                  changes: auditDiff.changes,
                  source: "import",
                  revived: isSoftDeleted,
                } as Prisma.InputJsonValue,
              })
            }
            updated++
            success++
            touchedSurveyIds.add(existing.id)
            wardIdsSeen.add(ward.id)
            continue
          }
        }

        try {
          const created = await this.prisma.survey.create({
            data: {
              ...payload,
              floors: {
                create: floors.map((f) => ({
                  floorLabel: f.floorLabel,
                  areaSqFt: f.areaSqFt,
                  areaSqMeter: f.areaSqMeter,
                  usageType: f.usageType,
                  usageFactor: f.usageFactor,
                  buildingType: f.buildingType,
                  sortOrder: f.sortOrder,
                  rawSegment: f.rawSegment,
                })),
              },
            },
          })
          inserted++
          success++
          touchedSurveyIds.add(created.id)
          wardIdsSeen.add(ward.id)
        } catch (createErr) {
          // Race / leftover soft-delete: unique surveyId — revive that row instead.
          if (
            createErr instanceof Prisma.PrismaClientKnownRequestError &&
            createErr.code === "P2002"
          ) {
            const conflict = await this.prisma.survey.findUnique({
              where: { surveyId },
            })
            if (conflict) {
              await this.prisma.$transaction(async (tx) => {
                await tx.surveyFloor.deleteMany({
                  where: { surveyId: conflict.id },
                })
                await tx.survey.update({
                  where: { id: conflict.id },
                  data: {
                    ...payload,
                    deletedAt: null,
                    status: "ACTIVE",
                    floors: {
                      create: floors.map((f) => ({
                        floorLabel: f.floorLabel,
                        areaSqFt: f.areaSqFt,
                        areaSqMeter: f.areaSqMeter,
                        usageType: f.usageType,
                        usageFactor: f.usageFactor,
                        buildingType: f.buildingType,
                        sortOrder: f.sortOrder,
                        rawSegment: f.rawSegment,
                      })),
                    },
                  },
                })
              })
              updated++
              success++
              touchedSurveyIds.add(conflict.id)
              wardIdsSeen.add(ward.id)
              continue
            }
          }
          throw createErr
        }
      } catch (err) {
        failed++
        await this.prisma.importError.create({
          data: {
            importJobId: job.id,
            rowNumber,
            surveyId: rawSurveyId || null,
            message: formatImportErrorMessage(err),
            severity: "error",
          },
        })
      }
    }

    const reconcileWardId = shouldReconcileWardAfterImport({
      duplicateStrategy: job.duplicateStrategy,
      failedRows: failed,
      wardIdsSeen,
      touchedSurveyIds,
    })
    if (reconcileWardId) {
      pruned = await this.reconcileWardOrphans({
        wardId: reconcileWardId,
        keepSurveyIds: touchedSurveyIds,
        importJobId: job.id,
        actorId: job.createdById,
      })
      if (pruned > 0) {
        this.logger.log(
          `Import ${job.id}: soft-deleted ${pruned} orphan survey(s) in ward ${reconcileWardId} not present in file`
        )
      }
    }

    const status = importResultStatus(success, failed)

    return this.prisma.importJob.update({
      where: { id: job.id },
      data: {
        status,
        processedRows: processed,
        successRows: success,
        failedRows: failed,
        skippedRows: skipped,
        insertedRows: inserted,
        updatedRows: updated,
        warningRows: pruned,
        completedAt: new Date(),
      },
    })
  }

  /**
   * Soft-delete surveys in a ward that were not touched by a successful
   * single-ward UPDATE import (file is source of truth for that ward).
   */
  private async reconcileWardOrphans(input: {
    wardId: string
    keepSurveyIds: ReadonlySet<string>
    importJobId: string
    actorId: string | null
  }): Promise<number> {
    const orphans = await this.prisma.survey.findMany({
      where: orphanSurveyWhere(input.wardId, input.keepSurveyIds),
      select: { id: true, surveyId: true },
    })
    if (orphans.length === 0) return 0

    if (!shouldPruneOrphanCount(orphans.length, input.keepSurveyIds.size)) {
      this.logger.warn(
        `Import ${input.importJobId}: skipped reconcile for ward ${input.wardId} — ${orphans.length} orphan(s) exceeds safe prune cap (kept ${input.keepSurveyIds.size}). Re-upload the full ward file or prune manually.`
      )
      return 0
    }

    const now = new Date()
    await this.prisma.survey.updateMany({
      where: { id: { in: orphans.map((o) => o.id) } },
      data: { status: "DELETED", deletedAt: now },
    })

    for (const orphan of orphans) {
      await this.audit.log({
        action: "SURVEY_DELETED",
        entity: "Survey",
        entityId: orphan.id,
        actorId: input.actorId ?? undefined,
        oldValue: {
          surveyId: orphan.surveyId,
          source: "import-reconcile",
          importJobId: input.importJobId,
        } as Prisma.InputJsonValue,
      })
    }

    return orphans.length
  }

  /** Property rows are matched against everything already saved for these wards. */
  private async buildDhanauraPlan(
    db: Prisma.TransactionClient,
    job: { fileName: string; duplicateStrategy: DuplicateStrategy },
    layout: WorkbookLayout
  ): Promise<DhanauraImportPlan> {
    const map = layout.dhanauraMap
    if (!map) throw new BadRequestException("Dhanaura column map is missing")
    const ulbCode = getUlbCode()
    const rows: PlanInput["rows"] = []
    for (
      let rowNumber = layout.headerRowNumber + 1;
      rowNumber <= layout.sheet.rowCount;
      rowNumber++
    ) {
      rows.push({
        rowNumber,
        parsed: parseDhanauraRow(
          readRowStrings(layout.sheet.getRow(rowNumber), layout.columnCount),
          map,
          layout.sheetWardNumber,
          { registeredOwnerColumn: layout.registeredOwnerColumn }
        ),
      })
    }
    const wards = await db.ward.findMany({ select: { id: true, number: true } })
    const numbers = new Set(rows.map((row) => row.parsed.wardNumber))
    const wardIds = wards
      .filter((ward) => numbers.has(ward.number))
      .map((ward) => ward.id)
      .sort()
    const generatedIds = rows.flatMap(({ parsed }) => {
      if (parsed.empty) return []
      const id = importErrorSurveyId({
        ulbCode,
        wardNumber: parsed.wardNumber,
        houseKey: parsed.houseKey,
        propertyType: parsed.propertyType,
      })
      return id ? [id] : []
    })
    const saved = await db.survey.findMany({
      where: {
        OR: [{ wardId: { in: wardIds } }, { surveyId: { in: generatedIds } }],
      },
      select: {
        id: true,
        surveyId: true,
        wardId: true,
        status: true,
        deletedAt: true,
        ownerName: true,
        ownerFatherName: true,
        mobile: true,
        houseNo: true,
        presentHouseNo: true,
        locality: true,
        propertyType: true,
        yearOfConstruction: true,
        roadType: true,
        taxRateZone: true,
        parcelNo: true,
        propertyNo: true,
        plotAreaSqFt: true,
        totalBuiltUpAreaSqFt: true,
        hasMunicipalWaterSupply: true,
        waterSourceType: true,
        floorsRaw: true,
        sourceExtras: true,
        importJobId: true,
        createdById: true,
        updatedById: true,
        _count: { select: { demands: true, payments: true } },
      },
    })
    const plan = planDhanauraImport({
      rows,
      wards,
      existing: saved.map(({ _count, ...row }) => ({
        ...row,
        hasLedger: _count.demands > 0 || _count.payments > 0,
      })),
      ulbCode,
      strategy: job.duplicateStrategy,
    })
    // "Ward - 19.xlsx" holding Ward 17 rows is almost certainly the wrong file.
    const named = /ward\D{0,5}(\d{1,3})/i.exec(job.fileName)?.[1]
    if (named && !plan.wards.some((ward) => ward.wardNumber === Number(named))) {
      plan.issues.unshift({
        rowNumber: layout.headerRowNumber,
        surveyId: null,
        field: "wardNumber",
        message: `The file name says Ward ${Number(named)}, but the sheet holds Ward ${plan.wards.map((ward) => ward.wardNumber).join(", ") || "unknown"}. Check that this is the right file.`,
        severity: "warning",
      })
      plan.counts.warnings++
    }
    return plan
  }

  /** Rows to remove because the full ward file no longer lists them. */
  private removableOrphans(
    plan: DhanauraImportPlan,
    strategy: DuplicateStrategy
  ): string[] {
    const ward = shouldReconcileWardAfterImport({
      duplicateStrategy: strategy,
      failedRows: plan.counts.rejected,
      wardIdsSeen: new Set(plan.wards.map((row) => row.wardId)),
      touchedSurveyIds: new Set(plan.rows.map((row) => String(row.rowNumber))),
    })
    if (!ward) return []
    const removable = plan.notInFile.filter((row) => row.removable)
    return shouldPruneOrphanCount(removable.length, plan.rows.length)
      ? removable.map((row) => row.id)
      : []
  }

  /**
   * Reports exactly what the import would do. Reads only: no property, job or
   * error row is written.
   */
  async dryRun(jobId: string) {
    const job = await this.prisma.importJob.findUnique({ where: { id: jobId } })
    if (!job) throw new NotFoundException("Import job not found")
    if (!job.objectKey) throw new BadRequestException("The file is missing")
    const workbook = await readWorkbook(await this.storage.getObject(job.objectKey))
    const layout = resolveWorkbookLayout(workbook)
    if (!layout?.dhanauraMap) {
      throw new BadRequestException({
        code: "DRY_RUN_UNSUPPORTED",
        message:
          "A dry run is available for the ward GIS workbooks only. This file uses another layout.",
      })
    }
    const plan = await this.buildDhanauraPlan(this.prisma, job, layout)
    const removed = new Set(this.removableOrphans(plan, job.duplicateStrategy))
    const fieldByColumn = new Map(
      Object.entries(layout.dhanauraMap)
        .filter(([, index]) => index >= 0)
        .map(([field, index]) => [index, field])
    )
    return {
      jobId: job.id,
      fileName: job.fileName,
      duplicateStrategy: job.duplicateStrategy,
      sheet: layout.sheet.name,
      headerRowNumber: layout.headerRowNumber,
      columns: layout.headers.flatMap((header, index) =>
        header.trim()
          ? [{ header, field: fieldByColumn.get(index) ?? null }]
          : []
      ),
      counts: plan.counts,
      wards: plan.wards,
      changedFields: countChangedFields(plan),
      issues: plan.issues.slice(0, 200),
      issuesTotal: plan.issues.length,
      notInFile: {
        total: plan.notInFile.length,
        willBeRemoved: removed.size,
        sample: plan.notInFile.slice(0, 20).map((row) => ({
          surveyId: row.surveyId,
          willBeRemoved: removed.has(row.id),
        })),
      },
    }
  }

  /**
   * One transaction for the whole file: either every accepted row is saved, or
   * nothing is. Rejected rows are listed on the job and change nothing.
   */
  private async processDhanauraJob(
    job: {
      id: string
      fileName: string
      duplicateStrategy: DuplicateStrategy
      createdById: string | null
    },
    layout: WorkbookLayout
  ) {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Two imports, or an import and its retry, take turns.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('survey-import'))`
          const plan = await this.buildDhanauraPlan(tx, job, layout)
          return this.applyDhanauraPlan(tx, job, layout, plan)
        },
        { maxWait: 60_000, timeout: 15 * 60_000 }
      )
    } catch (err) {
      const message = formatImportErrorMessage(err)
      this.logger.error(`Import ${job.id} rolled back: ${message}`)
      return this.failJob(
        job.id,
        `Nothing was imported. Every change was rolled back: ${message}`
      )
    }
  }

  private async applyDhanauraPlan(
    tx: Prisma.TransactionClient,
    job: {
      id: string
      fileName: string
      duplicateStrategy: DuplicateStrategy
      createdById: string | null
    },
    layout: WorkbookLayout,
    plan: DhanauraImportPlan
  ) {
    const actorId = job.createdById ?? undefined
    const inserts = plan.rows.flatMap((row) =>
      row.action === "INSERT" ? [{ ...row, id: randomUUID() }] : []
    )
    for (const chunk of chunked(inserts, 500)) {
      await tx.survey.createMany({
        data: chunk.map((row) => ({
          ...row.data,
          id: row.id,
          wardId: row.wardId,
          sourceExtras: row.data.sourceExtras as Prisma.InputJsonValue,
          dataQualityStatus: row.dataQualityStatus,
          importJobId: job.id,
          status: "ACTIVE" as const,
        })),
      })
      await tx.surveyFloor.createMany({
        data: chunk.flatMap((row) =>
          row.floors.map((floor) => ({ ...floor, surveyId: row.id }))
        ),
      })
    }

    const audits: Prisma.AuditLogCreateManyInput[] = []
    for (const row of plan.rows) {
      if (row.action !== "UPDATE") continue
      if (row.floors) {
        await tx.surveyFloor.deleteMany({ where: { surveyId: row.id } })
      }
      await tx.survey.update({
        where: { id: row.id },
        data: {
          ...row.data,
          sourceExtras: row.data.sourceExtras as Prisma.InputJsonValue,
          dataQualityStatus: row.dataQualityStatus,
          importJobId: job.id,
          deletedAt: null,
          status: "ACTIVE",
          ...(row.floors ? { floors: { create: row.floors } } : {}),
        },
      })
      audits.push({
        action: "SURVEY_UPDATED",
        entity: "Survey",
        entityId: row.id,
        actorId,
        newValue: {
          changes: row.changes,
          source: "import",
          importJobId: job.id,
          revived: row.revived,
        } as unknown as Prisma.InputJsonValue,
      })
    }

    const removed = this.removableOrphans(plan, job.duplicateStrategy)
    if (removed.length > 0) {
      await tx.survey.updateMany({
        where: { id: { in: removed } },
        data: { status: "DELETED", deletedAt: new Date() },
      })
      for (const id of removed) {
        audits.push({
          action: "SURVEY_DELETED",
          entity: "Survey",
          entityId: id,
          actorId,
          oldValue: {
            surveyId: plan.notInFile.find((row) => row.id === id)?.surveyId,
            source: "import-reconcile",
            importJobId: job.id,
          } as Prisma.InputJsonValue,
        })
      }
    }
    audits.push({
      action: "SURVEY_IMPORT_COMPLETED",
      entity: "ImportJob",
      entityId: job.id,
      actorId,
      newValue: {
        fileName: job.fileName,
        duplicateStrategy: job.duplicateStrategy,
        ...plan.counts,
        removed: removed.length,
        wards: plan.wards,
      } as unknown as Prisma.InputJsonValue,
    })
    await tx.auditLog.createMany({ data: audits })
    // A retried job replaces its own list instead of adding to it.
    await tx.importError.deleteMany({ where: { importJobId: job.id } })
    await tx.importError.createMany({
      data: plan.issues.map((issue) => ({ ...issue, importJobId: job.id })),
    })

    const { counts } = plan
    const success =
      counts.inserted + counts.updated + counts.unchanged + counts.skipped
    return tx.importJob.update({
      where: { id: job.id },
      data: {
        status: importResultStatus(success, counts.rejected),
        mappingPreset: "dhanaura-gis",
        columnMapping: {
          ...(layoutSummary(layout, {
            emptyRows: counts.emptyRows,
            duplicateRows: counts.alreadyInPortal,
            identityWarnings: counts.warnings,
          }) as Prisma.InputJsonObject),
          summary: { ...counts, removed: removed.length },
          wards: plan.wards,
        } as unknown as Prisma.InputJsonValue,
        totalRows: counts.found,
        processedRows: counts.found,
        successRows: success,
        failedRows: counts.rejected,
        skippedRows: counts.skipped,
        insertedRows: counts.inserted,
        updatedRows: counts.updated,
        warningRows: counts.warnings,
        completedAt: new Date(),
      },
    })
  }

  private async failJob(jobId: string, message: string) {
    await this.prisma.importError.create({
      data: {
        importJobId: jobId,
        rowNumber: 1,
        message,
        severity: "error",
      },
    })
    return this.prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: ImportJobStatus.FAILED,
        failedRows: 1,
        completedAt: new Date(),
      },
    })
  }

  /** Match existing survey by canonical id, legacy Excel id, or ward+parcel+property. */
  private async findImportDuplicate(input: {
    surveyId: string
    rawSurveyId: string
    wardId: string
    parcelNo: string | null
    propertyNo: string | null
  }) {
    const byCanonical = await this.prisma.survey.findUnique({
      where: { surveyId: input.surveyId },
    })
    // Include soft-deleted: surveyId is globally unique and create would P2002.
    if (byCanonical) return byCanonical

    if (input.rawSurveyId !== input.surveyId) {
      const byRaw = await this.prisma.survey.findUnique({
        where: { surveyId: input.rawSurveyId },
      })
      if (byRaw) return byRaw
    }

    if (input.parcelNo && input.propertyNo) {
      return this.prisma.survey.findFirst({
        where: {
          wardId: input.wardId,
          parcelNo: input.parcelNo,
          propertyNo: input.propertyNo,
          deletedAt: null,
        },
      })
    }

    return null
  }

  async exportSurveys(
    filters: { wardId?: string; status?: string },
    user: AuthUser
  ) {
    const ward = filters.wardId
      ? await this.prisma.ward.findUnique({ where: { id: filters.wardId } })
      : null

    const surveys = await this.prisma.survey.findMany({
      where: {
        deletedAt: null,
        status: filters.status ? (filters.status as never) : { not: "DELETED" },
        ...(filters.wardId ? { wardId: filters.wardId } : {}),
      },
      include: { ward: true },
      orderBy: [
        { ward: { number: "asc" } },
        { parcelNo: "asc" },
        { surveyId: "asc" },
      ],
      take: 50000,
    })

    const preset = detectExportPreset(ward?.number)
    const workbook = buildSurveyExportWorkbook(
      surveys as SurveyExportRecord[],
      preset
    )
    const fileName = buildSurveyExportFilename({ wardNumber: ward?.number })

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
    const objectKey = `exports/${fileName}`
    await this.storage.putObject(
      objectKey,
      buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )

    const job = await this.prisma.exportJob.create({
      data: {
        filters,
        status: "COMPLETED",
        fileKey: objectKey,
        fileName,
        rowCount: surveys.length,
        createdById: user.id,
        completedAt: new Date(),
      },
    })

    const url = await this.storage.getSignedUrl(objectKey, 600)
    return { job, url }
  }
}

/** Short, actionable import error text (avoid dumping full Prisma invoke stacks). */
function formatImportErrorMessage(err: unknown): string {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      const target = Array.isArray(err.meta?.target)
        ? (err.meta.target as string[]).join(", ")
        : String(err.meta?.target ?? "unique field")
      return `Duplicate value for ${target}. Another survey already uses this Survey Id / identity.`
    }
    if (err.code === "P2003") {
      return "Related record missing (foreign key). Check ward / reference data."
    }
    return `Database error ${err.code}: ${err.message.split("\n")[0] ?? err.message}`
  }
  if (err instanceof Error) {
    const first = err.message.split("\n")[0]?.trim()
    return first && first.length > 0 ? first : "Import row failed"
  }
  return "Import row failed"
}

function throwImportHeaderFailure(
  logger: Logger,
  failure: WorkbookHeaderFailure
): never {
  logger.warn(
    `Import header invalid sheet=${failure.selectedSheet} headerRow=${failure.headerRowNumber} missing=${failure.missingRequired.join("|")} unrecognized=${failure.unrecognizedHeaders.slice(0, 20).join("|")}`
  )
  throw new BadRequestException({
    code: failure.code,
    message: failure.message,
    details: {
      selectedSheet: failure.selectedSheet,
      headerRowNumber: failure.headerRowNumber,
      missingRequired: failure.missingRequired,
      unrecognizedHeaders: failure.unrecognizedHeaders,
      suggestedCorrection: failure.suggestedCorrection,
      normalizedHeaders: failure.normalizedHeaders,
    },
  })
}

function assertImportFile(file: Express.Multer.File) {
  if (!file?.buffer?.length) {
    throw new BadRequestException("Excel file is required")
  }
  const name = file.originalname.toLowerCase()
  if (!name.endsWith(".xlsx")) {
    throw new BadRequestException(
      "Only .xlsx files can be imported. Open an older .xls file in Excel and save it as .xlsx first."
    )
  }
  const maxMb = Number(process.env.IMPORT_MAX_FILE_SIZE_MB ?? 50)
  if (file.size > maxMb * 1024 * 1024) {
    throw new BadRequestException(`File must be under ${maxMb}MB`)
  }
}

async function readWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer)
  } catch {
    throw new BadRequestException(
      "Workbook could not be read. Use a valid .xlsx file."
    )
  }
  if (workbook.worksheets.length === 0) {
    throw new BadRequestException("Workbook has no usable survey data")
  }
  return workbook
}

function* chunked<T>(items: T[], size: number): Generator<T[]> {
  for (let start = 0; start < items.length; start += size) {
    yield items.slice(start, start + size)
  }
}

/** How many properties each field would change on, most affected first. */
function countChangedFields(
  plan: DhanauraImportPlan
): Array<{ field: string; count: number }> {
  const totals = new Map<string, number>()
  for (const row of plan.rows) {
    if (row.action !== "UPDATE") continue
    for (const { field } of row.changes) {
      totals.set(field, (totals.get(field) ?? 0) + 1)
    }
  }
  return [...totals]
    .map(([field, count]) => ({ field, count }))
    .sort((x, y) => y.count - x.count)
}

function layoutSummary(
  layout: WorkbookLayout,
  counts?: {
    emptyRows: number
    duplicateRows: number
    identityWarnings?: number
  }
): Prisma.InputJsonValue {
  return {
    headerRowNumber: layout.headerRowNumber,
    unmappedColumns: layout.unmappedColumns,
    storedExtraFields: layout.storedExtraFields,
    emptyRows: counts?.emptyRows ?? 0,
    duplicateRows: counts?.duplicateRows ?? 0,
    identityWarnings: counts?.identityWarnings ?? 0,
  }
}

export function importResultStatus(
  success: number,
  failed: number
): ImportJobStatus {
  if (failed === 0 && success > 0) return ImportJobStatus.COMPLETED
  if (success > 0) return ImportJobStatus.PARTIAL
  return ImportJobStatus.FAILED
}
