import { uuid } from "./contracts.js"
import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import {
  readPlayProviderConfig,
  type PlayProviderConfig,
} from "./play-provider.js"
import { readPlayCatalog } from "./play-catalog.js"
import { readFinancialRetention } from "./financial-rights.js"

export type PlayConfig = {
  provider: PlayProviderConfig
  encryptionKey: Buffer
  testAccounts?: Set<string>
  purchasesEnabled: boolean
  supportEnabled?: boolean
  amount: number
}

export function readPlayConfig(
  env: NodeJS.ProcessEnv = process.env,
): PlayConfig | undefined {
  function flag(key: string) {
    const value = env["GIFTS_GOOGLE_PLAY_" + key]
    if (value && value !== "true" && value !== "false")
      throw Error("Invalid Google Play flag: " + key)
    return value === "true"
  }
  const enabled = flag("PAYMENTS_ENABLED"),
    purchasesEnabled = flag("PURCHASES_ENABLED")
  if (!enabled && !purchasesEnabled) return
  const item = readPlayCatalog(env)[0],
    raw = env.GIFTS_GOOGLE_PLAY_PRICE_MINOR
  if (
    !enabled ||
    !item ||
    !raw ||
    !/^[1-9][0-9]{0,7}$/.test(raw) ||
    !readFinancialRetention(env)
  )
    throw Error(
      "Configure Play catalog, SGD price and financial retention before enabling payments",
    )
  const provider = readPlayProviderConfig(env)
  if (purchasesEnabled && provider.mode === "live" && !flag("LIVE_APPROVED"))
    throw Error("Live purchases require explicit approval")
  const file = env.GIFTS_GOOGLE_PLAY_ENCRYPTION_KEY_FILE
  if (!file || !isAbsolute(file))
    throw Error("Missing absolute Play encryption key file")
  const secret = readFileSync(file, "utf8").trim()
  if (!/^[a-f0-9]{64}$/i.test(secret) || new Set(secret).size < 8)
    throw Error("Invalid Play encryption key")
  const testAccounts =
    provider.mode === "test"
      ? new Set(
          (env.GIFTS_GOOGLE_PLAY_TEST_ACCOUNTS ?? "")
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        )
      : undefined
  if (
    testAccounts &&
    ((purchasesEnabled && !testAccounts.size) ||
      [...testAccounts].some((id) => !uuid.test(id)))
  )
    throw Error(
      "Configure approved application account UUIDs for Play license testing",
    )
  return {
    provider,
    testAccounts,
    encryptionKey: Buffer.from(secret, "hex"),
    purchasesEnabled,
    supportEnabled: flag('SUPPORT_ENABLED'),
    amount: Number(raw),
  }
}
