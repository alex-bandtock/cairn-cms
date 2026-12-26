import { spaceMembers, users } from '../../src/db/schema.js';
import { hashPassword } from '../../src/auth/password.js';
import type { TestClient, TestContext } from './test-context.js';
import { createMinimalPdf, createTestPng } from './fixtures.js';

export interface BootstrappedSpace {
  spaceSlug: string;
  spaceId: string;
  adminClient: TestClient;
  adminUserId: string;
}

export async function setupAdminSpace(
  ctx: TestContext,
  options?: {
    email?: string;
    password?: string;
    spaceName?: string;
  },
): Promise<BootstrappedSpace> {
  const email = options?.email ?? 'admin@charity.org.uk';
  const password = options?.password ?? 'StrongPass123!';
  const client = ctx.createClient();

  const res = await client.json('/api/auth/setup', {
    method: 'POST',
    json: {
      email,
      password,
      name: 'Charity Admin',
      spaceName: options?.spaceName ?? 'Forth Test Charity',
    },
  });

  if (res.status !== 201) {
    throw new Error(`Setup failed (${res.status}): ${JSON.stringify(res.data)}`);
  }

  const space = res.data.spaces[0];
  return {
    spaceSlug: space.slug,
    spaceId: space.id,
    adminClient: client,
    adminUserId: res.data.user.id,
  };
}

export async function createSpaceMemberClient(
  ctx: TestContext,
  spaceId: string,
  role: 'admin' | 'editor' | 'reviewer',
  email: string,
  password = 'MemberPass123!',
): Promise<{ client: TestClient; userId: string }> {
  const passwordHash = await hashPassword(password);
  const inserted = await ctx.db
    .insert(users)
    .values({
      email: email.toLowerCase(),
      name: `${role} user`,
      passwordHash,
      isSuperAdmin: false,
      emailVerifiedAt: new Date(),
    })
    .returning({ id: users.id });

  const userId = inserted[0]!.id;
  await ctx.db.insert(spaceMembers).values({
    spaceId,
    userId,
    role,
  });

  const client = ctx.createClient();
  const loginRes = await client.json('/api/auth/login', {
    method: 'POST',
    json: { email, password },
  });
  if (loginRes.status !== 200) {
    throw new Error(
      `Login failed for ${email}: ${loginRes.status} ${JSON.stringify(loginRes.data)}`,
    );
  }

  return { client, userId };
}

export async function uploadTestAsset(
  client: TestClient,
  spaceSlug: string,
  options: {
    kind: 'png' | 'pdf';
    filename?: string;
    altText?: string | Record<string, string>;
    isDecorative?: boolean;
  },
): Promise<{ id: string; url: string; filename: string; mimeType: string }> {
  const buf =
    options.kind === 'png' ? await createTestPng(200, 140) : createMinimalPdf();
  const mime = options.kind === 'png' ? 'image/png' : 'application/pdf';
  const filename =
    options.filename ?? (options.kind === 'png' ? 'photo.png' : 'report.pdf');

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buf)], { type: mime }), filename);
  if (options.altText !== undefined) {
    form.append(
      'altText',
      typeof options.altText === 'string'
        ? options.altText
        : JSON.stringify(options.altText),
    );
  }
  if (options.isDecorative !== undefined) {
    form.append('isDecorative', String(options.isDecorative));
  }

  const res = await client.json(`/api/admin/spaces/${spaceSlug}/assets`, {
    method: 'POST',
    body: form,
  });

  if (res.status !== 201) {
    throw new Error(
      `Asset upload failed (${res.status}): ${JSON.stringify(res.data)}`,
    );
  }

  return res.data.asset;
}
