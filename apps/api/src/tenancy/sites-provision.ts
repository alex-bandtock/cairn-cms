import { WEBHOOK_EVENTS } from '@kist-cms/shared';
import type { KistDb } from '../db/index.js';
import { webhooks, type SpaceRow } from '../db/schema.js';
import type { Env } from '../config/env.js';
import { createApiKey } from '../delivery/api-keys.js';
import { generateWebhookSigningSecret } from '../webhooks/dispatcher.js';

export interface ProvisionKistSiteResult {
  provisioned: boolean;
  skipped?: boolean;
  status?: number;
  error?: string;
}

export interface InsertKistSitesWebhookInput {
  spaceId: string;
  name: string;
  url: string;
  signingSecret: string;
  events: string[];
  createdBy: string | null;
}

export interface ProvisionKistSiteParams {
  db: KistDb;
  env: Env;
  space: SpaceRow;
  actorUserId: string | null;
  fetchImpl?: typeof fetch;
  createApiKeyImpl?: typeof createApiKey;
  insertWebhookImpl?: (input: InsertKistSitesWebhookInput) => Promise<void>;
  timeoutMs?: number;
}

export type ProvisionKistSiteFn = (
  params: Pick<ProvisionKistSiteParams, 'db' | 'env' | 'space' | 'actorUserId'>,
) => Promise<ProvisionKistSiteResult>;

const DEFAULT_PROVISION_TIMEOUT_MS = 10_000;

export async function provisionKistSiteForSpace(
  params: ProvisionKistSiteParams,
): Promise<ProvisionKistSiteResult> {
  const {
    db,
    env,
    space,
    actorUserId,
    fetchImpl = globalThis.fetch,
    createApiKeyImpl = createApiKey,
    insertWebhookImpl,
    timeoutMs = DEFAULT_PROVISION_TIMEOUT_MS,
  } = params;

  if (!env.KIST_SITES_URL || !env.KIST_SITES_PROVISION_SECRET) {
    return { provisioned: false, skipped: true };
  }

  try {
    const delivery = await createApiKeyImpl(
      db,
      space,
      { name: 'Kist Sites Delivery', type: 'delivery' },
      actorUserId,
    );

    const preview = await createApiKeyImpl(
      db,
      space,
      { name: 'Kist Sites Preview', type: 'preview' },
      actorUserId,
    );

    const webhookSecret = generateWebhookSigningSecret();
    const webhookUrl = `${env.KIST_SITES_URL}/_webhooks/kist`;
    const events = [...WEBHOOK_EVENTS];

    if (insertWebhookImpl) {
      await insertWebhookImpl({
        spaceId: space.id,
        name: 'Kist Sites Cache Invalidation',
        url: webhookUrl,
        signingSecret: webhookSecret,
        events,
        createdBy: actorUserId,
      });
    } else {
      await db.insert(webhooks).values({
        spaceId: space.id,
        name: 'Kist Sites Cache Invalidation',
        url: webhookUrl,
        signingSecret: webhookSecret,
        events,
        isActive: true,
        createdBy: actorUserId,
      });
    }

    const kistBaseUrl = (
      env.APP_URL || `http://localhost:${env.PORT}`
    ).replace(/\/+$/, '');

    const response = await fetchImpl(`${env.KIST_SITES_URL}/api/v1/provision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.KIST_SITES_PROVISION_SECRET}`,
      },
      body: JSON.stringify({
        subdomain: space.slug,
        kistBaseUrl,
        kistSpaceSlug: space.slug,
        deliveryKey: delivery.key,
        previewKey: preview.key,
        webhookSecret,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.error(
        `[kist:sites] Provisioning request failed for space "${space.slug}" (HTTP ${response.status}):`,
        errText.slice(0, 500),
      );
      return {
        provisioned: false,
        status: response.status,
        error: `HTTP ${response.status}`,
      };
    }

    return {
      provisioned: true,
      status: response.status,
    };
  } catch (err) {
    console.error(
      `[kist:sites] Failed provisioning Kist Site for space "${space.slug}":`,
      err,
    );
    return {
      provisioned: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface DeprovisionKistSiteResult {
  deprovisioned: boolean;
  skipped?: boolean;
  notHosted?: boolean;
  status?: number;
  error?: string;
}

export interface DeprovisionKistSiteParams {
  env: Env;
  space: Pick<SpaceRow, 'id' | 'slug'>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export type DeprovisionKistSiteFn = (
  params: Pick<DeprovisionKistSiteParams, 'env' | 'space'>,
) => Promise<DeprovisionKistSiteResult>;

export async function deprovisionKistSiteForSpace(
  params: DeprovisionKistSiteParams,
): Promise<DeprovisionKistSiteResult> {
  const {
    env,
    space,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_PROVISION_TIMEOUT_MS,
  } = params;

  if (!env.KIST_SITES_URL || !env.KIST_SITES_PROVISION_SECRET) {
    return { deprovisioned: false, skipped: true };
  }

  try {
    const response = await fetchImpl(
      `${env.KIST_SITES_URL}/api/v1/provision/${encodeURIComponent(space.slug)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${env.KIST_SITES_PROVISION_SECRET}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );

    if (response.status === 404) {
      return {
        deprovisioned: false,
        notHosted: true,
        status: 404,
      };
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.error(
        `[kist:sites] Deprovisioning request failed for space "${space.slug}" (HTTP ${response.status}):`,
        errText.slice(0, 500),
      );
      return {
        deprovisioned: false,
        status: response.status,
        error: `HTTP ${response.status}`,
      };
    }

    return {
      deprovisioned: true,
      status: response.status,
    };
  } catch (err) {
    console.error(
      `[kist:sites] Failed deprovisioning Kist Site for space "${space.slug}":`,
      err,
    );
    return {
      deprovisioned: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
