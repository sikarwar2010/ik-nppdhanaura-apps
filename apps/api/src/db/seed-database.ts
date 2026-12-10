import type { PrismaClient } from "@prisma/client"
import { PERMISSIONS as PERMISSION_CODES } from "@workspace/types"

import { hashPassword } from "../auth/password-hash"
import { seedReferenceCatalogs } from "./reference-catalogs-seed"
import { resolveSeedAdminConfig } from "./seed-admin-config"

export type SeedLogger = {
  info: (message: string) => void
}

export type SeedOptions = {
  env?: NodeJS.ProcessEnv
  hashPassword?: (password: string) => Promise<string>
  logger?: SeedLogger
}

const defaultLogger: SeedLogger = {
  info: (message) => console.log(`[seed] ${message}`),
}

const WARDS = [
  { number: 1, code: "W01", name: "वार्ड नंबर 1 - सुभाषनगर (उत्तर-पश्चिम)" },
  { number: 2, code: "W02", name: "वार्ड नंबर 2 - सुभाषनगर (दक्षिण)" },
  { number: 3, code: "W03", name: "वार्ड नंबर 3 - सुभाषनगर (पूर्वी भाग)" },
  { number: 4, code: "W04", name: "वार्ड नंबर 4 - अट्टा" },
  { number: 5, code: "W05", name: "वार्ड नंबर 5 - कंचनबाजार" },
  { number: 6, code: "W06", name: "वार्ड नंबर 6 - गाँधीनगर (पूर्वी)" },
  { number: 7, code: "W07", name: "वार्ड नंबर 7 - कटरा (उत्तर-पश्चिम)" },
  { number: 8, code: "W08", name: "वार्ड नंबर 8 - कटरा (दक्षिण-पश्चिम)" },
  { number: 9, code: "W09", name: "वार्ड नंबर 9 - कटरा (दक्षिण)" },
  { number: 10, code: "W10", name: "वार्ड नंबर 10 - गाँधीनगर (दक्षिणी)" },
  { number: 11, code: "W11", name: "वार्ड नंबर 11 - महादेव (पश्चिमी)" },
  { number: 12, code: "W12", name: "वार्ड नंबर 12 - कटरा (उत्तरी)" },
  { number: 13, code: "W13", name: "वार्ड नंबर 13 - महादेव (उत्तर-पश्चिम)" },
  { number: 14, code: "W14", name: "वार्ड नंबर 14 - कटरा (मध्य-3)" },
  { number: 15, code: "W15", name: "वार्ड नंबर 15 - कटरा (मध्य-2)" },
  { number: 16, code: "W16", name: "वार्ड नंबर 16 - कटरा (पश्चिम)" },
  { number: 17, code: "W17", name: "वार्ड नंबर 17 - कटरा (मध्य-1)" },
  { number: 18, code: "W18", name: "वार्ड नंबर 18 - सोसाइटी" },
  { number: 19, code: "W19", name: "वार्ड नंबर 19 - गढ़ी" },
  { number: 20, code: "W20", name: "वार्ड नंबर 20 - चामुंडा (उत्तरी)" },
  { number: 21, code: "W21", name: "वार्ड नंबर 21 - कटरा" },
  { number: 22, code: "W22", name: "वार्ड नंबर 22 - महादेव (दक्षिणी)" },
  { number: 23, code: "W23", name: "वार्ड नंबर 23 - कटरा (पूर्वी)" },
  { number: 24, code: "W24", name: "वार्ड नंबर 24 - चामुंडा (दक्षिणी)" },
  { number: 25, code: "W25", name: "वार्ड नंबर 25 - विजय नगर" },
] as const

function resolveWardSeed(env: NodeJS.ProcessEnv) {
  const configured = env.MUNICIPALITY_WARDS_JSON?.trim()
  if (!configured) return WARDS

  const parsed: unknown = JSON.parse(configured)
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("MUNICIPALITY_WARDS_JSON must be a non-empty JSON array.")
  }

  const codes = new Set<string>()
  const numbers = new Set<number>()
  return parsed.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(
        `MUNICIPALITY_WARDS_JSON entry ${index + 1} must be an object.`
      )
    }

    const ward = item as Record<string, unknown>
    const code = typeof ward.code === "string" ? ward.code.trim() : ""
    const name = typeof ward.name === "string" ? ward.name.trim() : ""
    const number = ward.number
    if (
      typeof number !== "number" ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      code.length === 0 ||
      code.length > 40 ||
      name.length === 0 ||
      name.length > 120
    ) {
      throw new Error(
        `MUNICIPALITY_WARDS_JSON entry ${index + 1} must include a positive ward number, code (1-40 characters), and name (1-120 characters).`
      )
    }
    if (codes.has(code) || numbers.has(number)) {
      throw new Error(
        `MUNICIPALITY_WARDS_JSON contains a duplicate ward number or code at entry ${index + 1}.`
      )
    }
    codes.add(code)
    numbers.add(number)
    return { number, code, name }
  })
}

/** Human-readable labels for catalog permission codes (@workspace/types). */
const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  "dashboard:read": "View dashboard",
  "survey:read": "View surveys",
  "survey:create": "Create surveys",
  "survey:update": "Update surveys",
  "survey:delete": "Delete surveys",
  "survey:bulk-delete": "Clear all live surveys in a ward",
  "survey:pii:read": "View survey PII",
  "import:read": "View imports",
  "import:create": "Run imports",
  "export:read": "View exports",
  "export:create": "Export data",
  "report:read": "View reports",
  "report:export": "Export reports",
  "demand:read": "View assessment-year demands and outstanding balances",
  "demand:publish": "Publish an assessment-year property demand",
  "demand:adjust": "Record demand credits, debits, and opening balances",
  "payment:allocate": "Allocate a successful payment to published demands",
  "payment:collect": "Collect offline property tax and issue a receipt",
  "payment:reverse": "Reverse a successful payment",
  "user:read": "View users",
  "user:create": "Create users",
  "user:update": "Update users",
  "user:delete": "Deactivate users",
  "role:read": "View roles",
  "role:create": "Create roles",
  "role:update": "Update roles",
  "role:delete": "Delete roles",
  "permission:read": "View permissions",
  "settings:update": "Update settings",
  "audit:read": "View audit logs",
  "file:read": "View files",
  "file:create": "Upload files",
}

function buildPermissionRow(code: string): {
  code: string
  resource: string
  action: string
  description: string
} {
  const colon = code.lastIndexOf(":")
  return {
    code,
    resource: code.slice(0, colon),
    action: code.slice(colon + 1),
    description: PERMISSION_DESCRIPTIONS[code] ?? code,
  }
}

const PERMISSIONS = PERMISSION_CODES.map(buildPermissionRow)

const DEPARTMENT_ADMIN_DENIED = new Set([
  "role:create",
  "role:update",
  "role:delete",
  "survey:bulk-delete",
  "system:production-reset",
])

/** Department Admin gets operational access, not user/role write or ward wipe. */
export function isGrantedToDepartmentAdmin(code: string): boolean {
  return !code.startsWith("user:") && !DEPARTMENT_ADMIN_DENIED.has(code)
}

const ROLE_PERMISSIONS: Record<string, string[] | "*"> = {
  SUPER_ADMIN: "*",
  DEPARTMENT_ADMIN: PERMISSIONS.map((p) => p.code).filter(
    isGrantedToDepartmentAdmin
  ),
  CLERK: [
    "dashboard:read",
    "survey:read",
    "survey:create",
    "survey:update",
    "survey:pii:read",
    "import:read",
    "import:create",
    "export:read",
    "export:create",
    "report:read",
    "report:export",
    "demand:read",
    "demand:publish",
    "payment:allocate",
    "payment:collect",
    "file:read",
    "file:create",
  ],
  OPERATOR: [
    "dashboard:read",
    "survey:read",
    "survey:create",
    "survey:update",
    "file:read",
    "file:create",
    "report:read",
    "demand:read",
  ],
}

const ROLES = [
  {
    code: "SUPER_ADMIN",
    name: "Super Admin",
    description: "Full system access — users, roles, settings, and all modules",
    isSystem: true,
  },
  {
    code: "DEPARTMENT_ADMIN",
    name: "Department Admin",
    description:
      "Department administrator — operational access; cannot manage users",
    isSystem: true,
  },
  {
    code: "CLERK",
    name: "Clerk",
    description: "Office clerk — surveys, imports, and reports",
    isSystem: true,
  },
  {
    code: "OPERATOR",
    name: "Operator",
    description: "Field / ops staff — ward surveys and property records",
    isSystem: true,
  },
]

export async function seedDatabase(
  prisma: PrismaClient,
  options: SeedOptions = {}
) {
  const env = options.env ?? process.env
  const hashPasswordFn = options.hashPassword ?? hashPassword
  const logger = options.logger ?? defaultLogger
  const adminConfig = resolveSeedAdminConfig(env)

  logger.info("Seeding reference data...")

  for (const ward of resolveWardSeed(env)) {
    await prisma.ward.upsert({
      where: { number: ward.number },
      update: { code: ward.code, name: ward.name, isActive: true },
      create: { ...ward, isActive: true },
    })
  }

  await seedReferenceCatalogs(prisma)

  for (const permission of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: permission.code },
      update: {
        resource: permission.resource,
        action: permission.action,
        description: permission.description,
      },
      create: permission,
    })
  }

  const allPermissions = await prisma.permission.findMany()
  const permissionByCode = new Map(
    allPermissions.map((p: { code: string }) => [p.code, p])
  )

  for (const role of ROLES) {
    const saved = await prisma.role.upsert({
      where: { code: role.code },
      update: {
        name: role.name,
        description: role.description,
        isSystem: role.isSystem,
      },
      create: role,
    })

    const codes = ROLE_PERMISSIONS[role.code]
    const selected =
      codes === "*"
        ? allPermissions
        : (codes ?? [])
            .map((code) => permissionByCode.get(code))
            .filter((p): p is (typeof allPermissions)[number] => Boolean(p))

    for (const permission of selected) {
      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: saved.id,
            permissionId: permission.id,
          },
        },
        update: {},
        create: {
          roleId: saved.id,
          permissionId: permission.id,
        },
      })
    }
  }

  const existingAdmin = await prisma.user.findUnique({
    where: { email: adminConfig.email },
  })

  // An existing Super Admin keeps the password set in the portal; restarting
  // the container must not silently revert a rotation. SEED_ADMIN_RESET_PASSWORD
  // is the explicit, one-shot recovery path.
  let update: {
    name: string
    emailVerified: boolean
    status?: "ACTIVE"
    passwordHash?: string
  } = { name: adminConfig.name, emailVerified: true }

  if (!existingAdmin) {
    logger.info("Seeding Super Admin...")
  } else if (adminConfig.resetPassword) {
    logger.info(
      "Super Admin exists; SEED_ADMIN_RESET_PASSWORD is set, resetting password and reactivating the account. Remove the flag after this deploy."
    )
    update = {
      ...update,
      status: "ACTIVE",
      passwordHash: await hashPasswordFn(adminConfig.password),
    }
  } else {
    logger.info(
      "Super Admin already exists; password left unchanged (set SEED_ADMIN_RESET_PASSWORD=true once to reset it)."
    )
  }

  const admin = await prisma.user.upsert({
    where: { email: adminConfig.email },
    update,
    create: {
      email: adminConfig.email,
      name: adminConfig.name,
      emailVerified: true,
      status: "ACTIVE",
      passwordHash: await hashPasswordFn(adminConfig.password),
    },
  })

  const superAdminRole = await prisma.role.findUniqueOrThrow({
    where: { code: "SUPER_ADMIN" },
  })

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: admin.id,
        roleId: superAdminRole.id,
      },
    },
    update: {},
    create: {
      userId: admin.id,
      roleId: superAdminRole.id,
    },
  })

  logger.info("Database initialization completed.")
  logger.info(`Super Admin email: ${adminConfig.email}`)
  logger.info(`Wards: ${WARDS.length}`)
  logger.info(`Permissions: ${PERMISSIONS.length}`)
  logger.info(`Roles: ${ROLES.length}`)
}
