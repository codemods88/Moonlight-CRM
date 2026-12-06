import { HttpError } from "../lib/http";
import { prismaUnscoped } from "../lib/prisma";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../lib/workspaceSecretsCrypto";

const SECRET_NAME = /^[A-Za-z][A-Za-z0-9._-]{1,63}$/;
const MAX_SECRET_LENGTH = 16_384;

export type WorkspaceSecretMetadata = {
  id: string;
  name: string;
  description: string | null;
  lastRotatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

export function isValidWorkspaceSecretName(value: string): boolean {
  return SECRET_NAME.test(value);
}

function validName(name: string): string {
  if (!isValidWorkspaceSecretName(name)) {
    throw new HttpError(
      400,
      "Secret names must start with a letter and use letters, numbers, dots, dashes or underscores.",
    );
  }
  return name;
}

export async function listWorkspaceSecrets(workspaceId: string): Promise<WorkspaceSecretMetadata[]> {
  return prismaUnscoped.workspaceSecret.findMany({
    where: { workspaceId },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      description: true,
      lastRotatedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

/**
 * Creates or rotates a secret. The plaintext is encrypted before it reaches
 * the database and is never included in a response.
 */
export async function putWorkspaceSecret(options: {
  workspaceId: string;
  name: string;
  value: string;
  actorId: string;
  description?: string | null;
}): Promise<WorkspaceSecretMetadata> {
  const name = validName(options.name);
  if (typeof options.value !== "string" || options.value.length === 0) {
    throw new HttpError(400, "Secret value is required.");
  }
  if (options.value.length > MAX_SECRET_LENGTH) {
    throw new HttpError(400, "Secret value is too long.");
  }
  const row = await prismaUnscoped.workspaceSecret.upsert({
    where: { workspaceId_name: { workspaceId: options.workspaceId, name } },
    create: {
      workspaceId: options.workspaceId,
      name,
      ciphertext: encryptWorkspaceSecret(options.value),
      description: options.description ?? null,
      createdById: options.actorId,
      updatedById: options.actorId,
    },
    update: {
      ciphertext: encryptWorkspaceSecret(options.value),
      ...(options.description !== undefined ? { description: options.description } : {}),
      updatedById: options.actorId,
      lastRotatedAt: new Date(),
    },
    select: {
      id: true,
      name: true,
      description: true,
      lastRotatedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return row;
}

/** Internal read for a module. Callers must never return this value to a client. */
export async function readWorkspaceSecret(
  workspaceId: string,
  name: string,
): Promise<string | null> {
  const row = await prismaUnscoped.workspaceSecret.findUnique({
    where: { workspaceId_name: { workspaceId, name: validName(name) } },
    select: { ciphertext: true },
  });
  if (!row) return null;
  return decryptWorkspaceSecret(row.ciphertext);
}

export async function deleteWorkspaceSecret(workspaceId: string, name: string): Promise<boolean> {
  const result = await prismaUnscoped.workspaceSecret.deleteMany({
    where: { workspaceId, name: validName(name) },
  });
  return result.count === 1;
}
