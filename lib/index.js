/*
 * Host half of dsh-role-router. Configuration lives in settings.json under
 * DSH_MODEL_ROLES_DIR (default ~/.dsh/model-roles) and is read again for every
 * model-facing tool call, so saving the settings page takes effect without a
 * restart.
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createTurnVerifyTracker,
  normalizeAutoVerify,
  runAutoVerifyOnTurnStopping,
  validateAutoVerifyInput,
} from './auto-verify.js'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

export const name = 'model-roles'
export const inject = ['tools', 'systemPrompt', 'llm', 'webServer', 'agents']

const ROLE_KEYS = ['final', 'quick', 'verify_facts', 'review', 'diagnose']
const ROLE_SET = new Set(ROLE_KEYS)
const SWITCH_ROLES = ['final']
const SETTINGS_ROUTE = '/model-roles/settings'
const PRICING_FETCH_ROUTE = '/model-roles/pricing/fetch'
const PRICING_AI_ROUTE = '/model-roles/pricing/ai'
const SESSION_POLICY_ROUTE = '/model-roles/session-policy'
const TOKEN_META = 'dsh-model-roles-token'
const TOKEN_HEADER = 'x-dsh-model-roles-token'
const MAX_BODY_BYTES = 64 * 1024
const ROUTER_TIMEOUT_MS = 8000
const ROUTER_ACTION_ROLES = ['diagnose', 'review', 'verify_facts', 'final']
const ONE_SHOT_ROLE_KEYS = ['review', 'verify_facts', 'diagnose']
const USAGE_ROLE_KEYS = [...ONE_SHOT_ROLE_KEYS, 'quick']
const DEFAULT_DAILY_LIMIT = 25
const MAX_DAILY_LIMIT = 200
const MAX_MATERIAL_CHARS = 120000
const DEFAULT_ONE_SHOT_MAX_TOKENS = 6000
const MAX_ONE_SHOT_MAX_TOKENS = 16000
const ONE_SHOT_MAX_ATTEMPTS = 2
const ONE_SHOT_RETRY_DELAY_MS = 4000
const ONE_SHOT_ATTEMPT_TIMEOUT_MS = 240000
const SETTINGS_SCHEMA_VERSION = 1
const USAGE_VERSION = 1
const USAGE_RETENTION_DAYS = 62
const MAX_USAGE_MODEL_ENTRIES = 200
const PRICING_TIMEOUT_MS = 10000
const MAX_PRICING_URL_LENGTH = 2000
const PRICING_PROBE_BUDGET_MS = 25000
const PRICING_PROBE_PATHS = ['/api/pricing', '/api/pricing.json']
const DEFAULT_CURRENCIES = {
  USD: { symbol: '$', decimals: 2 },
  CNY: { symbol: '¥', decimals: 2 },
}
const DEFAULT_BILLING = {
  baseCurrency: 'USD',
  currencies: DEFAULT_CURRENCIES,
  providers: {},
  prices: {},
}

const PRICING_EXTRACT_SYSTEM = '你是价格表抽取器。下面是一个模型定价页面的文本。请抽取模型名称和价格，单位以页面为准（每百万 token 的输入、输出、缓存命中输入、缓存写入）。只输出一个 JSON 对象：{"模型名": {"in": 数字, "out": 数字, "cacheRead": 数字, "cacheWrite": 数字}}。页面里没有的字段填 0，不要编造，不要解释。'

const ONE_SHOT_SYSTEMS = {
  review: '你是独立复核者。只根据用户给出的材料找缺漏和风险，不改写。只列阻断项和高风险项，最多 8 条；每条格式：问题一句 + 建议一句，不超过 60 字；不要复述材料、不要写前言、不要写总结段。总长度不超过 1200 字。最后单独一行：能不能拿去拍板。材料里没有依据的不要编；没有严重问题就只回一行"未发现阻断项"。',
  verify_facts: '你是事实核查员。只根据材料核对；返回四栏：claim / verdict / evidence / fix。证据不足写"无证据"，不要编。',
  diagnose: '你是排查员。只根据材料给根因假设、支撑证据、下一步检查；明确区分已证实和推测；不要假设自己能读文件或跑命令。',
}

const ONE_SHOT_DESCRIPTIONS = {
  review: '一次性复核：只根据传入材料找缺漏和风险，不读文件、不跑命令。',
  verify_facts: '一次性事实核查：只根据传入材料核对 claim，不读文件、不跑命令。',
  diagnose: '一次性排查：只根据传入材料给根因假设和证据，不读文件、不跑命令。',
}

const SHANGHAI_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const QUICK_SYSTEM = '你是快速助手，回答要短、直接、可直接使用，不要客套，不要复述问题。'

const ROUTER_ROLE_INSTRUCTIONS = {
  diagnose: {
    toolName: 'diagnose',
    hint: '先自己跑命令/看日志/复现取证，把证据整理成文本再调它；它不会自己查',
  },
  review: {
    toolName: 'review',
    hint: '自己把计划/改动/证据整理成材料再调它；它不会自己读文件',
  },
  verify_facts: {
    toolName: 'verify_facts',
    hint: '把要核对的语句和证据整理好再调它',
  },
  final: {
    toolName: 'switch_role',
    hint: '写成品前切到成稿模型',
  },
  quick: {
    toolName: 'quick_answer',
    hint: '把这句短任务交给它',
  },
}

export function buildModelRolesPrompt(settings) {
  const safe = isObject(settings) ? settings : {}
  const hasFinal = isConfiguredRole(safe.final)
  const hasQuick = isConfiguredRole(safe.quick)
  const activeOneShots = ONE_SHOT_ROLE_KEYS.filter((roleKey) => isConfiguredRole(safe[roleKey]))
  if (!hasFinal && !hasQuick && activeOneShots.length === 0) return ''

  const lines = ['## 模型分工']
  if (hasFinal) {
    lines.push('- 给用户看的成品（报告、邮件、文档、提测说明、最终答复）收尾时调用 `switch_role(role="final")`：下一步由成稿模型直接写完整成品；本回合结束自动切回切换前的模型。切换后不要再复述、改写或补充说明。')
  }
  if (activeOneShots.length > 0) {
    const names = activeOneShots.map((key) => `\`${key}\``).join('、')
    lines.push(`- ${names} 是一次性调用：不会自己读文件、不会跑命令。调用前先把材料整理成文本（文件内容、diff、命令输出、证据），材料越精炼越好，上限 12 万字符。`)
  }
  if (isConfiguredRole(safe.verify_facts)) {
    lines.push('- 对外事实（数字、日期、引用、版本号、政策、外部结论）用 `verify_facts` 核对；它只根据你给的材料返回四栏（claim/verdict/evidence/fix）。')
  }
  if (isConfiguredRole(safe.review)) {
    lines.push('- 高风险交付（数据结论、代码改动、派活前的任务拆分、发布清单）用 `review` 做独立复核；只返回问题清单和证据，不重写。')
  }
  if (isConfiguredRole(safe.diagnose)) {
    lines.push('- 出了问题先自己跑命令、看日志、复现取证，再把证据整理成材料交给 `diagnose`；它只返回根因假设、证据和下一步检查。')
  }
  if (hasQuick) {
    lines.push('- 短小的翻译、摘要、分类、格式转换、短问答用 `quick_answer`。')
  }
  lines.push('- 这些调用花钱，非必要不用；日常任务自己干。')
  return lines.join('\n')
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isPositiveFiniteNumber(value) {
  return isFiniteNumber(value) && value > 0
}

function isNonNegativeFiniteNumber(value) {
  return isFiniteNumber(value) && value >= 0
}

function defaultBilling() {
  const currencies = {}
  for (const [code, currency] of Object.entries(DEFAULT_BILLING.currencies)) {
    currencies[code] = { ...currency }
  }
  const providers = {}
  for (const [providerId, provider] of Object.entries(DEFAULT_BILLING.providers)) {
    providers[providerId] = { ...provider }
  }
  const prices = {}
  for (const [modelKey, price] of Object.entries(DEFAULT_BILLING.prices)) {
    prices[modelKey] = {
      in: price.in,
      out: price.out,
      cacheRead: price.cacheRead,
      cacheWrite: price.cacheWrite,
    }
  }
  return {
    baseCurrency: DEFAULT_BILLING.baseCurrency,
    currencies,
    providers,
    prices,
  }
}

function validModelKey(value) {
  if (typeof value !== 'string') return false
  const key = value.trim()
  const separator = key.indexOf('/')
  return separator > 0 && separator < key.length - 1
}

function validProviderId(value) {
  return typeof value === 'string' && value.trim() !== '' && !value.includes('/')
}

function normalizePricingUrl(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '') return ''
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : ''
  } catch {
    return ''
  }
}

function validatePricingUrl(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error('billing.providers 的 pricingUrl 必须是字符串')
  const text = value.trim()
  if (text === '') return ''
  try {
    const url = new URL(text)
    if (url.protocol === 'http:' || url.protocol === 'https:') return text
  } catch {
    // Fall through to the validation error below.
  }
  throw new Error('billing.providers 的 pricingUrl 必须是 http(s) 地址或空字符串')
}

function normalizeCurrencyCode(value) {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return /^[A-Z0-9]{1,8}$/.test(text) ? text : ''
}

function defaultCurrencyEntry(code) {
  const normalized = normalizeCurrencyCode(code)
  if (normalized === 'USD') return { symbol: '$', decimals: 2 }
  if (normalized === 'CNY') return { symbol: '¥', decimals: 2 }
  return { symbol: (normalized || 'USD').slice(0, 4), decimals: 2 }
}

function cloneDefaultCurrencies() {
  const currencies = {}
  for (const [code, currency] of Object.entries(DEFAULT_CURRENCIES)) {
    currencies[code] = { ...currency }
  }
  return currencies
}

function normalizeCurrencyEntry(value) {
  if (!isObject(value)) return null
  const symbol = typeof value.symbol === 'string' ? value.symbol.trim() : ''
  if (symbol.length < 1 || symbol.length > 4) return null
  const decimals = Number.isInteger(value.decimals) && value.decimals >= 0 && value.decimals <= 4
    ? value.decimals
    : 2
  return { symbol, decimals }
}

function normalizeCurrencyEntries(value) {
  const currencies = {}
  if (!isObject(value)) return currencies
  for (const [rawCode, currency] of Object.entries(value)) {
    const code = normalizeCurrencyCode(rawCode)
    const entry = normalizeCurrencyEntry(currency)
    if (code === '' || entry === null || Object.hasOwn(currencies, code)) continue
    currencies[code] = entry
  }
  return currencies
}

function ensureCurrency(currencies, code, fallback) {
  const normalized = normalizeCurrencyCode(code) || 'USD'
  if (!Object.hasOwn(currencies, normalized)) {
    currencies[normalized] = isObject(fallback) && normalizeCurrencyEntry(fallback) !== null
      ? normalizeCurrencyEntry(fallback)
      : defaultCurrencyEntry(normalized)
  }
  return normalized
}

function providerPriceCurrencyCandidate(provider) {
  const explicit = normalizeCurrencyCode(provider?.priceCurrency)
  if (explicit !== '') return explicit
  if (provider?.mode === 'cny') return 'CNY'
  if (provider?.mode === 'usd') return 'USD'
  return ''
}

function defaultUnitName(currencyCode) {
  return normalizeCurrencyCode(currencyCode) || 'USD'
}

function defaultUnitToBase() {
  return 1
}

function normalizeUnitName(value, currencyCode) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length >= 1 && text.length <= 20 ? text : defaultUnitName(currencyCode)
}

function migratedUnitToBase(provider, priceCurrency, legacyCurrencyPerCredit) {
  if (isPositiveFiniteNumber(provider.unitToBase)) return provider.unitToBase
  if (isPositiveFiniteNumber(provider.unitToCny)) return provider.unitToCny
  if (priceCurrency === 'USD' && isPositiveFiniteNumber(legacyCurrencyPerCredit)) {
    return legacyCurrencyPerCredit
  }
  return defaultUnitToBase()
}

function normalizeProviderEntries(value, currencies, baseCurrency, legacyCurrencyPerCredit) {
  const providers = {}
  if (!isObject(value)) return providers
  const fallbackCurrency = Object.hasOwn(currencies, baseCurrency)
    ? baseCurrency
    : (Object.keys(currencies)[0] || 'USD')
  for (const [rawProviderId, provider] of Object.entries(value)) {
    const providerId = rawProviderId.trim()
    if (!validProviderId(providerId) || !isObject(provider)) continue
    const candidate = providerPriceCurrencyCandidate(provider)
    const priceCurrency = Object.hasOwn(currencies, candidate) ? candidate : fallbackCurrency
    providers[providerId] = {
      priceCurrency,
      groupRatio: isPositiveFiniteNumber(provider.groupRatio) ? provider.groupRatio : 1,
      unitName: normalizeUnitName(provider.unitName, priceCurrency),
      unitToBase: migratedUnitToBase(provider, priceCurrency, legacyCurrencyPerCredit),
      pricingUrl: normalizePricingUrl(provider.pricingUrl),
    }
  }
  return providers
}

function validateUnitName(value, providerId, priceCurrency) {
  if (value === undefined) return defaultUnitName(priceCurrency)
  if (typeof value !== 'string') {
    throw new Error(`billing.providers["${providerId}"].unitName 必须是 1~20 字符的字符串`)
  }
  const text = value.trim()
  if (text.length < 1 || text.length > 20) {
    throw new Error(`billing.providers["${providerId}"].unitName 必须是 1~20 字符的字符串`)
  }
  return text
}

function validateUnitToBase(value, providerId, priceCurrency, legacyCurrencyPerCredit, legacyValue) {
  const candidate = value === undefined ? legacyValue : value
  if (candidate === undefined) {
    if (priceCurrency === 'USD' && isPositiveFiniteNumber(legacyCurrencyPerCredit)) {
      return legacyCurrencyPerCredit
    }
    return defaultUnitToBase()
  }
  if (!isPositiveFiniteNumber(candidate)) {
    throw new Error(`billing.providers["${providerId}"].unitToBase 必须是大于 0 的有限数字`)
  }
  return candidate
}

function validateProviderEntries(value, currencies, baseCurrency, legacyCurrencyPerCredit) {
  if (!isObject(value)) throw new Error('billing.providers 必须是对象')
  const providers = {}
  for (const [rawProviderId, provider] of Object.entries(value)) {
    const providerId = rawProviderId.trim()
    if (!validProviderId(providerId)) {
      throw new Error(`billing.providers 的供应商 id「${rawProviderId}」不能为空且不能包含 /`)
    }
    if (Object.hasOwn(providers, providerId)) {
      throw new Error(`billing.providers 的供应商 id「${providerId}」重复`)
    }
    if (!isObject(provider)) {
      throw new Error(`billing.providers["${providerId}"] 必须是对象`)
    }
    for (const key of Object.keys(provider)) {
      if (
        key !== 'mode'
        && key !== 'priceCurrency'
        && key !== 'groupRatio'
        && key !== 'unitName'
        && key !== 'unitToBase'
        && key !== 'unitToCny'
        && key !== 'pricingUrl'
      ) {
        throw new Error(`billing.providers["${providerId}"] 不支持「${key}」`)
      }
    }
    const groupRatio = provider.groupRatio === undefined ? 1 : provider.groupRatio
    if (!isPositiveFiniteNumber(groupRatio)) {
      throw new Error(`billing.providers["${providerId}"].groupRatio 必须是大于 0 的有限数字`)
    }
    let priceCurrency = ''
    if (provider.priceCurrency !== undefined) {
      if (typeof provider.priceCurrency !== 'string') {
        throw new Error(`billing.providers["${providerId}"].priceCurrency 必须是币种代码`)
      }
      priceCurrency = normalizeCurrencyCode(provider.priceCurrency)
      if (priceCurrency === '') {
        throw new Error(`billing.providers["${providerId}"].priceCurrency 必须是 1~8 位字母数字`)
      }
    } else if (provider.mode !== undefined) {
      if (provider.mode !== 'usd' && provider.mode !== 'cny') {
        throw new Error(`billing.providers["${providerId}"].mode 只能是 usd 或 cny`)
      }
      priceCurrency = provider.mode === 'cny' ? 'CNY' : 'USD'
    } else {
      priceCurrency = baseCurrency
    }
    if (!Object.hasOwn(currencies, priceCurrency)) {
      throw new Error(`billing.providers["${providerId}"].priceCurrency 必须在 currencies 中定义`)
    }
    providers[providerId] = {
      priceCurrency,
      groupRatio,
      unitName: validateUnitName(provider.unitName, providerId, priceCurrency),
      unitToBase: validateUnitToBase(
        provider.unitToBase,
        providerId,
        priceCurrency,
        legacyCurrencyPerCredit,
        provider.unitToCny,
      ),
      pricingUrl: validatePricingUrl(provider.pricingUrl),
    }
  }
  return providers
}

function normalizePriceEntries(value) {
  const prices = {}
  if (!isObject(value)) return prices
  for (const [rawKey, price] of Object.entries(value)) {
    const modelKey = rawKey.trim()
    if (!validModelKey(modelKey) || !isObject(price)) continue
    if (!isNonNegativeFiniteNumber(price.in) || !isNonNegativeFiniteNumber(price.out)) continue
    prices[modelKey] = {
      in: price.in,
      out: price.out,
      cacheRead: isNonNegativeFiniteNumber(price.cacheRead) ? price.cacheRead : 0,
      cacheWrite: isNonNegativeFiniteNumber(price.cacheWrite) ? price.cacheWrite : 0,
    }
  }
  return prices
}

function legacyBaseCurrencyInfo(value) {
  if (typeof value === 'string') {
    return { code: normalizeCurrencyCode(value), symbol: '', explicitCurrencies: false }
  }
  if (isObject(value)) {
    const symbol = typeof value.symbol === 'string' ? value.symbol.trim() : ''
    return {
      code: normalizeCurrencyCode(value.code),
      symbol: symbol.length >= 1 && symbol.length <= 4 ? symbol : '',
      explicitCurrencies: false,
    }
  }
  return { code: '', symbol: '', explicitCurrencies: false }
}

function validateCurrencyEntries(value) {
  if (!isObject(value)) throw new Error('billing.currencies 必须是对象')
  const entries = Object.entries(value)
  if (entries.length === 0) throw new Error('billing.currencies 必须是非空对象')
  const currencies = {}
  for (const [rawCode, currency] of entries) {
    const code = normalizeCurrencyCode(rawCode)
    if (code === '') {
      throw new Error(`billing.currencies 的币种代码「${rawCode}」必须是 1~8 位字母数字`)
    }
    if (Object.hasOwn(currencies, code)) {
      throw new Error(`billing.currencies 的币种代码「${code}」重复`)
    }
    if (!isObject(currency)) {
      throw new Error(`billing.currencies["${code}"] 必须是对象`)
    }
    for (const key of Object.keys(currency)) {
      if (key !== 'symbol' && key !== 'decimals') {
        throw new Error(`billing.currencies["${code}"] 不支持「${key}」`)
      }
    }
    const symbol = typeof currency.symbol === 'string' ? currency.symbol.trim() : ''
    if (symbol.length < 1 || symbol.length > 4) {
      throw new Error(`billing.currencies["${code}"].symbol 必须是 1~4 字符的非空字符串`)
    }
    if (!Number.isInteger(currency.decimals) || currency.decimals < 0 || currency.decimals > 4) {
      throw new Error(`billing.currencies["${code}"].decimals 必须是 0~4 的整数`)
    }
    currencies[code] = { symbol, decimals: currency.decimals }
  }
  return currencies
}

function normalizeBilling(value) {
  const defaults = defaultBilling()
  if (!isObject(value)) return defaults
  const legacyCurrencyPerCredit = isPositiveFiniteNumber(value.currencyPerCredit)
    ? value.currencyPerCredit
    : undefined
  const explicitCurrencies = normalizeCurrencyEntries(value.currencies)
  const hadCurrencies = Object.keys(explicitCurrencies).length > 0
  const currencies = hadCurrencies ? explicitCurrencies : cloneDefaultCurrencies()
  const baseInfo = legacyBaseCurrencyInfo(value.baseCurrency)
  let baseCurrency = baseInfo.code
  if (baseCurrency === '') {
    baseCurrency = Object.hasOwn(currencies, 'USD') ? 'USD' : (Object.keys(currencies)[0] || 'USD')
  }
  if (!hadCurrencies && baseInfo.symbol !== '') {
    currencies[baseCurrency] = { symbol: baseInfo.symbol, decimals: 2 }
  }
  ensureCurrency(
    currencies,
    baseCurrency,
    baseInfo.symbol === '' ? undefined : { symbol: baseInfo.symbol, decimals: 2 },
  )
  if (isObject(value.providers)) {
    for (const provider of Object.values(value.providers)) {
      if (!isObject(provider)) continue
      const candidate = providerPriceCurrencyCandidate(provider)
      if (candidate !== '') ensureCurrency(currencies, candidate)
    }
  }
  const providers = isObject(value.providers)
    ? normalizeProviderEntries(value.providers, currencies, baseCurrency, legacyCurrencyPerCredit)
    : {}
  const prices = normalizePriceEntries(value.prices)
  return { baseCurrency, currencies, providers, prices }
}

function validatePriceEntries(value, allowEmpty = false) {
  if (!isObject(value)) {
    throw new Error('billing.prices 必须是非空对象')
  }
  if (Object.keys(value).length === 0) {
    if (allowEmpty) return {}
    throw new Error('billing.prices 必须是非空对象')
  }
  const prices = {}
  for (const [rawKey, price] of Object.entries(value)) {
    const modelKey = rawKey.trim()
    if (!validModelKey(modelKey)) {
      throw new Error(`billing.prices 的模型键「${rawKey}」必须形如 provider/model`)
    }
    if (Object.hasOwn(prices, modelKey)) {
      throw new Error(`billing.prices 的模型键「${modelKey}」重复`)
    }
    if (!isObject(price)) {
      throw new Error(`billing.prices["${modelKey}"] 必须是对象`)
    }
    for (const key of Object.keys(price)) {
      if (key !== 'in' && key !== 'out' && key !== 'cacheRead' && key !== 'cacheWrite') {
        throw new Error(`billing.prices["${modelKey}"] 不支持「${key}」`)
      }
    }
    if (!isNonNegativeFiniteNumber(price.in)) {
      throw new Error(`billing.prices["${modelKey}"].in 必须是 >=0 的有限数字`)
    }
    if (!isNonNegativeFiniteNumber(price.out)) {
      throw new Error(`billing.prices["${modelKey}"].out 必须是 >=0 的有限数字`)
    }
    const cacheRead = Object.hasOwn(price, 'cacheRead') ? price.cacheRead : 0
    const cacheWrite = Object.hasOwn(price, 'cacheWrite') ? price.cacheWrite : 0
    if (!isNonNegativeFiniteNumber(cacheRead)) {
      throw new Error(`billing.prices["${modelKey}"].cacheRead 必须是 >=0 的有限数字`)
    }
    if (!isNonNegativeFiniteNumber(cacheWrite)) {
      throw new Error(`billing.prices["${modelKey}"].cacheWrite 必须是 >=0 的有限数字`)
    }
    prices[modelKey] = { in: price.in, out: price.out, cacheRead, cacheWrite }
  }
  return prices
}

function validateBillingInput(value) {
  if (value === undefined) return defaultBilling()
  if (!isObject(value)) throw new Error('billing 必须是对象')
  const legacyCurrencyPerCredit = isPositiveFiniteNumber(value.currencyPerCredit)
    ? value.currencyPerCredit
    : undefined
  for (const key of Object.keys(value)) {
    const allowed = key === 'providers'
      || key === 'currencyPerCredit'
      || key === 'prices'
      || key === 'baseCurrency'
      || key === 'currencies'
    if (!allowed) {
      throw new Error(`billing 不支持「${key}」`)
    }
  }
  const currencies = value.currencies === undefined
    ? cloneDefaultCurrencies()
    : validateCurrencyEntries(value.currencies)
  let baseCurrency = ''
  if (value.baseCurrency === undefined) {
    baseCurrency = Object.hasOwn(currencies, 'USD') ? 'USD' : Object.keys(currencies)[0]
  } else if (typeof value.baseCurrency === 'string') {
    baseCurrency = normalizeCurrencyCode(value.baseCurrency)
    if (baseCurrency === '') {
      throw new Error('billing.baseCurrency 必须是 1~8 位字母数字币种代码')
    }
  } else if (isObject(value.baseCurrency)) {
    baseCurrency = normalizeCurrencyCode(value.baseCurrency.code)
    if (baseCurrency === '') {
      throw new Error('billing.baseCurrency.code 必须是 1~8 位字母数字')
    }
    const symbol = typeof value.baseCurrency.symbol === 'string'
      ? value.baseCurrency.symbol.trim()
      : ''
    if (symbol.length < 1 || symbol.length > 4) {
      throw new Error('billing.baseCurrency.symbol 必须是 1~4 字符的非空字符串')
    }
    if (!Object.hasOwn(currencies, baseCurrency)) {
      if (value.currencies !== undefined) {
        throw new Error('billing.baseCurrency 必须在 currencies 中定义')
      }
      currencies[baseCurrency] = { symbol, decimals: 2 }
    } else if (value.currencies === undefined) {
      currencies[baseCurrency] = { symbol, decimals: 2 }
    }
  } else {
    throw new Error('billing.baseCurrency 必须是币种代码')
  }
  if (!Object.hasOwn(currencies, baseCurrency)) {
    throw new Error('billing.baseCurrency 必须在 currencies 中定义')
  }
  const providers = value.providers === undefined
    ? {}
    : validateProviderEntries(value.providers, currencies, baseCurrency, legacyCurrencyPerCredit)
  const prices = value.prices === undefined ? {} : validatePriceEntries(value.prices, true)
  return {
    baseCurrency,
    currencies,
    providers,
    prices,
  }
}

function pricingRequestError(message, statusCode = 502) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function validatePricingRequestUrl(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw pricingRequestError('价格页地址不合法', 400)
  const text = value.trim()
  if (text === '') return ''
  if (text.length > MAX_PRICING_URL_LENGTH) throw pricingRequestError('价格页地址不合法', 400)
  try {
    const url = new URL(text)
    if (url.protocol === 'http:' || url.protocol === 'https:') return text
  } catch {
    // Fall through to the validation error below.
  }
  throw pricingRequestError('价格页地址不合法', 400)
}

function firstTierExpression(expression) {
  const match = /\btier\s*\(/i.exec(expression)
  if (match === null) return expression
  const start = match.index + match[0].length
  let depth = 1
  let quote = ''
  for (let index = start; index < expression.length; index += 1) {
    const char = expression[index]
    if (quote !== '') {
      if (char === '\\') {
        index += 1
      } else if (char === quote) {
        quote = ''
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
    } else if (char === '(') {
      depth += 1
    } else if (char === ')') {
      depth -= 1
      if (depth === 0) return expression.slice(start, index)
    }
  }
  return expression.slice(start)
}

function parseBillingExpression(expression) {
  const coefficients = {}
  const pattern = /\b(cr|cc|p|c)\s*\*\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/gi
  for (const match of firstTierExpression(expression).matchAll(pattern)) {
    const name = match[1].toLowerCase()
    if (Object.hasOwn(coefficients, name)) continue
    coefficients[name] = Number(match[2])
  }
  if (!isNonNegativeFiniteNumber(coefficients.p) || !isNonNegativeFiniteNumber(coefficients.c)) {
    return undefined
  }
  return {
    in: coefficients.p,
    out: coefficients.c,
    cacheRead: isNonNegativeFiniteNumber(coefficients.cr) ? coefficients.cr : 0,
    cacheWrite: isNonNegativeFiniteNumber(coefficients.cc) ? coefficients.cc : 0,
  }
}

function emptyPricingStats() {
  return { priced: 0, perCall: 0, unpriced: 0 }
}

function summarizePricingPayload(payload) {
  if (!isObject(payload) || !Array.isArray(payload.data)) {
    throw pricingRequestError('价格接口返回的不是 new-api / one-api JSON')
  }
  const prices = {}
  const stats = emptyPricingStats()
  for (const item of payload.data) {
    if (!isObject(item)) {
      stats.unpriced += 1
      continue
    }
    const modelName = nonEmptyString(item.model_name) ? item.model_name.trim() : ''
    const price = modelName !== ''
      && typeof item.billing_expr === 'string'
      && item.billing_expr.trim() !== ''
      ? parseBillingExpression(item.billing_expr)
      : undefined
    if (price !== undefined) {
      prices[modelName] = price
      stats.priced += 1
    } else if (item.quota_type === 1 || isPositiveFiniteNumber(item.model_price)) {
      stats.perCall += 1
    } else {
      stats.unpriced += 1
    }
  }
  return { prices, stats }
}

function parsePricingPayload(payload) {
  return summarizePricingPayload(payload).prices
}

async function fetchPricingResource(url, options = {}) {
  const timeoutMs = isPositiveFiniteNumber(options.timeoutMs)
    ? Math.min(options.timeoutMs, PRICING_TIMEOUT_MS)
    : PRICING_TIMEOUT_MS
  const redirect = options.redirect === 'manual' ? 'manual' : 'follow'
  let response
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json, text/html;q=0.9, text/plain;q=0.8' },
      redirect,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      const seconds = Math.max(1, Math.ceil(timeoutMs / 1000))
      throw pricingRequestError(`价格接口请求超时（${seconds} 秒）`, 504)
    }
    throw pricingRequestError(`价格接口请求失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) {
    throw pricingRequestError(`价格接口返回 HTTP ${response.status}`)
  }
  let text
  try {
    text = await response.text()
  } catch {
    throw pricingRequestError('读取价格页面失败')
  }
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    payload = undefined
  }
  if (isObject(payload) && Array.isArray(payload.data)) {
    const summary = summarizePricingPayload(payload)
    return { kind: 'json', prices: summary.prices, stats: summary.stats }
  }
  return { kind: 'text', text: text.slice(0, MAX_MATERIAL_CHARS) }
}

async function fetchPricingUrl(url) {
  const resource = await fetchPricingResource(url)
  if (resource.kind === 'json') return resource.prices
  throw pricingRequestError('价格接口返回的不是 new-api / one-api JSON')
}

async function fetchProviderPricing(providerId, requestedUrl = '') {
  const settings = await readSettings()
  const provider = settings.billing.providers[providerId]
  const savedUrl = typeof provider?.pricingUrl === 'string' ? provider.pricingUrl.trim() : ''
  const overrideUrl = validatePricingRequestUrl(requestedUrl)
  const url = overrideUrl !== '' ? overrideUrl : savedUrl
  if (url === '') throw pricingRequestError('该供应商未配置价格页地址', 400)
  const resource = await fetchPricingResource(url)
  if (resource.kind !== 'json') {
    throw pricingRequestError('价格接口返回的不是 new-api / one-api JSON')
  }
  return {
    prices: resource.prices,
    stats: resource.stats,
    url,
    savedUrl,
    urlSaved: url === savedUrl,
  }
}

function sanitizeAiPrices(parsed) {
  if (!isObject(parsed)) return {}
  const fields = ['in', 'out', 'cacheRead', 'cacheWrite']
  const prices = {}
  for (const [rawModelName, rawPrice] of Object.entries(parsed)) {
    const modelName = rawModelName.trim()
    if (modelName === '' || !isObject(rawPrice)) continue
    const price = {}
    let valid = true
    for (const field of fields) {
      const value = Object.hasOwn(rawPrice, field) ? rawPrice[field] : 0
      if (!isNonNegativeFiniteNumber(value)) {
        valid = false
        break
      }
      price[field] = value
    }
    if (valid) prices[modelName] = price
  }
  return prices
}

function parseAiPriceJson(raw) {
  if (typeof raw !== 'string') throw pricingRequestError('AI 查价没有返回文本')
  const start = raw.indexOf('{')
  if (start < 0) throw pricingRequestError('AI 查价没有返回 JSON')
  let end = -1
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index]
    if (quoted) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        quoted = false
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        end = index
        break
      }
    }
  }
  if (end < 0) throw pricingRequestError('AI 查价没有返回 JSON')
  let parsed
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    throw pricingRequestError('AI 查价返回的 JSON 无法解析')
  }
  if (!isObject(parsed)) throw pricingRequestError('AI 查价返回的 JSON 不是对象')
  return sanitizeAiPrices(parsed)
}

async function extractPricingWithAi(ctx, settings, text) {
  let role = isConfiguredRole(settings.quick) ? settings.quick : undefined
  if (role === undefined) {
    role = ROLE_KEYS
      .map((roleKey) => settings[roleKey])
      .find((candidate) => isConfiguredRole(candidate))
  }
  if (role === undefined) {
    throw pricingRequestError('请先配置快速回答或任一角色模型', 400)
  }

  let answer = ''
  for await (const chunk of ctx.llm.stream({
    ...selectionOf(role),
    maxTokens: 4000,
    system: PRICING_EXTRACT_SYSTEM,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  })) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') answer += chunk.text
  }
  if (answer.trim() === '') throw pricingRequestError('AI 查价没有返回内容')
  return parseAiPriceJson(answer)
}

function visibleHtmlTextLength(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .length
}

function isPricingShell(html) {
  const priceMatches = html.match(/[¥$€£]\s?\d/g)?.length ?? 0
  return priceMatches < 5 || visibleHtmlTextLength(html) < 2000
}

function pricingProbeCandidates(url) {
  try {
    const origin = new URL(url).origin
    return PRICING_PROBE_PATHS.map((path) => `${origin}${path}`)
  } catch {
    return []
  }
}

async function probePricingCandidates(url, deadline = Date.now() + PRICING_PROBE_BUDGET_MS) {
  const candidates = pricingProbeCandidates(url)
  for (const candidate of candidates) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    let resource
    try {
      resource = await fetchPricingResource(candidate, {
        timeoutMs: Math.min(PRICING_TIMEOUT_MS, remaining),
        redirect: 'manual',
      })
    } catch {
      continue
    }
    if (resource.kind !== 'json' || resource.stats.priced < 1) continue
    return {
      candidates,
      hit: { url: candidate, prices: resource.prices, stats: resource.stats },
    }
  }
  return { candidates, hit: null }
}

function aiPricingStats(prices) {
  return { priced: Object.keys(prices).length, perCall: 0, unpriced: 0 }
}

function apiAutoPricingResult(hit) {
  return {
    status: 'ok',
    method: 'api-auto',
    message: `已自动改用同域接口 ${hit.url}`,
    suggestedUrl: '',
    prices: hit.prices,
    stats: hit.stats,
  }
}

async function lookupPricingWithAi(ctx, settings, url, options = {}) {
  const extract = typeof options.extract === 'function'
    ? options.extract
    : extractPricingWithAi
  const probeBudgetMs = isPositiveFiniteNumber(options.probeBudgetMs)
    ? options.probeBudgetMs
    : PRICING_PROBE_BUDGET_MS
  const resource = await fetchPricingResource(url)
  if (resource.kind === 'json') {
    return {
      status: 'ok',
      method: 'json',
      message: '',
      suggestedUrl: '',
      prices: resource.prices,
      stats: resource.stats,
    }
  }

  const shell = isPricingShell(resource.text)
  let probe = { candidates: pricingProbeCandidates(url), hit: null }
  let probed = false
  if (shell) {
    probe = await probePricingCandidates(url, Date.now() + probeBudgetMs)
    probed = true
    if (probe.hit !== null) return apiAutoPricingResult(probe.hit)
  }

  const prices = sanitizeAiPrices(await extract(ctx, settings, resource.text))
  if (Object.keys(prices).length > 0) {
    return {
      status: 'ok',
      method: 'html-ai',
      message: '',
      suggestedUrl: '',
      prices,
      stats: aiPricingStats(prices),
    }
  }

  if (!probed) {
    probe = await probePricingCandidates(url, Date.now() + probeBudgetMs)
    if (probe.hit !== null) return apiAutoPricingResult(probe.hit)
  }

  return {
    status: 'empty',
    method: 'html-ai',
    message: '没有从页面解析到价格，页面可能需要 JavaScript 渲染',
    suggestedUrl: probe.candidates[0] ?? '',
    prices: {},
    stats: emptyPricingStats(),
  }
}

function normalizeDailyLimit(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_DAILY_LIMIT
    ? value
    : DEFAULT_DAILY_LIMIT
}

function shanghaiDateKey(date = new Date()) {
  return SHANGHAI_DATE_FORMAT.format(date)
}

async function consumeDailyRoleCall(settings, roleKey) {
  const limit = normalizeDailyLimit(settings.dailyLimit)
  const usage = await loadUsage()
  const day = ensureDayUsage(usage, shanghaiDateKey())
  if (day.role.calls >= limit) {
    throw new Error(`今日角色调用已达上限 ${limit} 次（插件 → 模型设置里可改）`)
  }
  day.role.calls += 1
  ensureRoleCounter(day.role.byRole, roleKey).calls += 1
  pruneUsage(usage)
  try {
    await queueUsageWrite(usage)
  } catch (error) {
    warnUsage(error)
  }
}

function isConfiguredRole(role) {
  return isObject(role) && nonEmptyString(role.provider) && nonEmptyString(role.model)
}

function unconfiguredError(roleKey) {
  return new Error(`「${roleKey}」还没配模型，请到 插件 → 模型分工 → 配置 里设置`)
}

function settingsPath() {
  return join(modelRolesHome(), 'settings.json')
}

function usagePath() {
  return join(modelRolesHome(), 'usage.json')
}

function sessionPoliciesPath() {
  return join(modelRolesHome(), 'sessions.json')
}

function modelRolesHome() {
  const configured = typeof process.env.DSH_MODEL_ROLES_DIR === 'string'
    ? process.env.DSH_MODEL_ROLES_DIR.trim()
    : ''
  return configured === '' ? join(homedir(), '.dsh', 'model-roles') : configured
}

export function normalizeSettings(value) {
  if (!isObject(value)) {
    return {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      router: { enabled: false },
      autoVerify: normalizeAutoVerify(undefined),
      dailyLimit: DEFAULT_DAILY_LIMIT,
      billing: defaultBilling(),
    }
  }
  const settings = { schemaVersion: SETTINGS_SCHEMA_VERSION }
  for (const roleKey of ROLE_KEYS) {
    const candidate = value[roleKey]
    if (!isObject(candidate)) continue
    const provider = nonEmptyString(candidate.provider) ? candidate.provider.trim() : ''
    const model = nonEmptyString(candidate.model) ? candidate.model.trim() : ''
    if (provider === '' || model === '') continue
    const role = { provider, model }
    if (nonEmptyString(candidate.reasoningEffort)) {
      role.reasoningEffort = candidate.reasoningEffort.trim()
    }
    if (Number.isSafeInteger(candidate.maxTokens) && candidate.maxTokens > 0) {
      role.maxTokens = candidate.maxTokens
    }
    settings[roleKey] = role
  }
  settings.router = {
    enabled: isObject(value.router) && typeof value.router.enabled === 'boolean'
      ? value.router.enabled
      : false,
  }
  settings.autoVerify = normalizeAutoVerify(value.autoVerify)
  settings.dailyLimit = normalizeDailyLimit(value.dailyLimit)
  settings.billing = normalizeBilling(value.billing)
  return settings
}

export function validateSettingsInput(value) {
  if (!isObject(value)) throw new Error('设置必须是对象')
  for (const key of Object.keys(value)) {
    if (
      !ROLE_SET.has(key)
      && key !== 'router'
      && key !== 'autoVerify'
      && key !== 'dailyLimit'
      && key !== 'billing'
      && key !== 'schemaVersion'
    ) {
      throw new Error(`未知设置项「${key}」`)
    }
  }

  const settings = { schemaVersion: SETTINGS_SCHEMA_VERSION }
  for (const roleKey of ROLE_KEYS) {
    if (!Object.hasOwn(value, roleKey) || value[roleKey] === undefined || value[roleKey] === null) {
      continue
    }
    const candidate = value[roleKey]
    if (!isObject(candidate)) throw new Error(`「${roleKey}」必须是对象`)

    const providerValue = candidate.provider
    const modelValue = candidate.model
    const providerEmpty = providerValue === undefined || providerValue === null || providerValue === ''
    const modelEmpty = modelValue === undefined || modelValue === null || modelValue === ''
    if (providerEmpty && modelEmpty) continue
    if (
      typeof providerValue !== 'string'
      || providerValue.trim() === ''
      || typeof modelValue !== 'string'
      || modelValue.trim() === ''
    ) {
      throw new Error(`「${roleKey}」需要同时填写 provider 和 model`)
    }
    const provider = providerValue.trim()
    const model = modelValue.trim()

    const role = { provider, model }
    if (candidate.reasoningEffort !== undefined && candidate.reasoningEffort !== null) {
      if (typeof candidate.reasoningEffort !== 'string') {
        throw new Error(`「${roleKey}」的 reasoningEffort 必须是字符串`)
      }
      const effort = candidate.reasoningEffort.trim()
      if (effort !== '') role.reasoningEffort = effort
    }
    if (candidate.maxTokens !== undefined && candidate.maxTokens !== null && candidate.maxTokens !== '') {
      if (!Number.isSafeInteger(candidate.maxTokens) || candidate.maxTokens <= 0) {
        throw new Error(`「${roleKey}」的 maxTokens 必须是正整数`)
      }
      role.maxTokens = candidate.maxTokens
    }
    settings[roleKey] = role
  }
  if (!Object.hasOwn(value, 'router')) {
    settings.router = { enabled: false }
  } else {
    const router = value.router
    if (!isObject(router)) throw new Error('router 必须是对象')
    for (const key of Object.keys(router)) {
      if (key !== 'enabled') throw new Error(`router 不支持「${key}」`)
    }
    if (typeof router.enabled !== 'boolean') throw new Error('router.enabled 必须是布尔值')
    settings.router = { enabled: router.enabled }
  }
  settings.autoVerify = Object.hasOwn(value, 'autoVerify')
    ? validateAutoVerifyInput(value.autoVerify)
    : normalizeAutoVerify(undefined)
  if (!Object.hasOwn(value, 'dailyLimit')) {
    settings.dailyLimit = DEFAULT_DAILY_LIMIT
  } else {
    if (
      !Number.isSafeInteger(value.dailyLimit)
      || value.dailyLimit < 1
      || value.dailyLimit > MAX_DAILY_LIMIT
    ) {
      throw new Error(`dailyLimit 必须是 1~${MAX_DAILY_LIMIT} 的整数`)
    }
    settings.dailyLimit = value.dailyLimit
  }
  settings.billing = validateBillingInput(value.billing)
  return settings
}

async function readSettings() {
  try {
    return normalizeSettings(JSON.parse(await readFile(settingsPath(), 'utf8')))
  } catch {
    return {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      router: { enabled: false },
      autoVerify: normalizeAutoVerify(undefined),
      dailyLimit: DEFAULT_DAILY_LIMIT,
      billing: defaultBilling(),
    }
  }
}

async function writeSettings(settings) {
  const path = settingsPath()
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(
    directory,
    `.settings.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}.tmp`,
  )
  try {
    const payload = { ...settings, schemaVersion: SETTINGS_SCHEMA_VERSION }
    await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

let billingConfigCache = null
let billingConfigLoadTask = null

async function getBillingConfig() {
  if (billingConfigCache !== null) return billingConfigCache
  if (billingConfigLoadTask === null) {
    billingConfigLoadTask = readSettings().then(
      (settings) => normalizeBilling(settings?.billing),
      () => defaultBilling(),
    ).then(
      (billing) => {
        billingConfigCache = billing
        return billing
      },
      () => {
        billingConfigCache = defaultBilling()
        return billingConfigCache
      },
    )
  }
  return billingConfigLoadTask
}

function cacheBillingConfig(billing) {
  billingConfigCache = normalizeBilling(billing)
  billingConfigLoadTask = Promise.resolve(billingConfigCache)
  return billingConfigCache
}

let usageCache = null
let usageLoadTask = null
let usageWriteTail = Promise.resolve()

function usageInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function emptyUsageCounter() {
  return { calls: 0, in: 0, out: 0, cr: 0, cw: 0 }
}

function emptyModelCounter() {
  return { ...emptyUsageCounter(), byModel: {} }
}

function normalizeModelCounters(value) {
  const byModel = {}
  if (!isObject(value)) return byModel
  for (const [modelKey, counter] of Object.entries(value)) {
    if (!nonEmptyString(modelKey) || !isObject(counter)) continue
    byModel[modelKey] = summarizeCounter(counter)
  }
  return byModel
}

function emptyPricingUsage() {
  return { base: 0, unpriced: 0, byProvider: {} }
}

function roundSixDecimals(value) {
  return Math.round(value * 1000000) / 1000000
}

function pricingNumber(value) {
  return isNonNegativeFiniteNumber(value) ? roundSixDecimals(value) : 0
}

function normalizePricingUsage(value) {
  const byProvider = {}
  const source = isObject(value?.byProvider) ? value.byProvider : {}
  for (const [providerId, providerUsage] of Object.entries(source)) {
    if (!nonEmptyString(providerId) || !isObject(providerUsage)) continue
    byProvider[providerId] = {
      units: pricingNumber(providerUsage.units),
      amount: pricingNumber(providerUsage.amount),
      unitName: nonEmptyString(providerUsage.unitName)
        ? providerUsage.unitName.trim()
        : 'USD',
    }
  }
  return {
    base: pricingNumber(value?.base),
    unpriced: usageInt(value?.unpriced),
    byProvider,
  }
}

function emptyDayUsage() {
  return {
    role: { ...emptyUsageCounter(), byRole: {} },
    router: emptyModelCounter(),
    chat: emptyModelCounter(),
    final: { calls: 0 },
    pricing: emptyPricingUsage(),
  }
}

function emptyUsage() {
  return { version: USAGE_VERSION, days: {} }
}

function ensureDayUsage(usage, dateKey) {
  if (!isObject(usage.days[dateKey])) usage.days[dateKey] = emptyDayUsage()
  return usage.days[dateKey]
}

function ensureRoleCounter(byRole, roleKey) {
  if (!isObject(byRole[roleKey])) {
    byRole[roleKey] = { ...emptyUsageCounter(), byModel: {} }
  }
  const counter = byRole[roleKey]
  if (!isObject(counter.byModel)) counter.byModel = {}
  return counter
}

function ensurePricingUsage(day, billing) {
  if (!isObject(day.pricing)) {
    const estimate = emptyCostEstimate()
    addRoleCost(estimate, day?.role, billing)
    addBucketCost(estimate, day?.router, billing)
    addBucketCost(estimate, day?.chat, billing)
    day.pricing = normalizePricingUsage({
      base: estimate.base,
      unpriced: estimate.unpricedCalls,
      byProvider: estimate.byProvider,
    })
  }
  return day.pricing
}

function normalizeDayUsage(value) {
  const roleSource = isObject(value?.role) ? value.role : {}
  const routerSource = isObject(value?.router) ? value.router : {}
  const chatSource = isObject(value?.chat) ? value.chat : {}
  const byRole = {}
  const byRoleSource = isObject(roleSource.byRole) ? roleSource.byRole : {}
  for (const roleKey of USAGE_ROLE_KEYS) {
    if (!isObject(byRoleSource[roleKey])) continue
    byRole[roleKey] = {
      calls: usageInt(byRoleSource[roleKey].calls),
      in: usageInt(byRoleSource[roleKey].in),
      out: usageInt(byRoleSource[roleKey].out),
      cr: usageInt(byRoleSource[roleKey].cr),
      cw: usageInt(byRoleSource[roleKey].cw),
      byModel: normalizeModelCounters(byRoleSource[roleKey].byModel),
    }
  }
  return {
    role: {
      calls: usageInt(roleSource.calls),
      in: usageInt(roleSource.in),
      out: usageInt(roleSource.out),
      cr: usageInt(roleSource.cr),
      cw: usageInt(roleSource.cw),
      byRole,
    },
    router: {
      calls: usageInt(routerSource.calls),
      in: usageInt(routerSource.in),
      out: usageInt(routerSource.out),
      cr: usageInt(routerSource.cr),
      cw: usageInt(routerSource.cw),
      byModel: normalizeModelCounters(routerSource.byModel),
    },
    chat: {
      calls: usageInt(chatSource.calls),
      in: usageInt(chatSource.in),
      out: usageInt(chatSource.out),
      cr: usageInt(chatSource.cr),
      cw: usageInt(chatSource.cw),
      byModel: normalizeModelCounters(chatSource.byModel),
    },
    final: {
      calls: usageInt(value?.final?.calls),
    },
    ...(isObject(value?.pricing) ? { pricing: normalizePricingUsage(value.pricing) } : {}),
  }
}

function normalizeUsage(value) {
  const usage = emptyUsage()
  if (!isObject(value) || !isObject(value.days)) return usage
  for (const [dateKey, day] of Object.entries(value.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue
    usage.days[dateKey] = normalizeDayUsage(day)
  }
  return pruneUsage(usage)
}

function pruneUsage(usage) {
  const keys = Object.keys(usage.days)
    .filter((dateKey) => /^\d{4}-\d{2}-\d{2}$/.test(dateKey))
    .sort()
    .slice(-USAGE_RETENTION_DAYS)
  const days = {}
  for (const dateKey of keys) days[dateKey] = usage.days[dateKey]
  usage.days = days
  usage.version = USAGE_VERSION
  return usage
}

async function loadUsage() {
  if (usageCache !== null) return usageCache
  if (usageLoadTask === null) {
    usageLoadTask = (async () => {
      let usage
      try {
        usage = normalizeUsage(JSON.parse(await readFile(usagePath(), 'utf8')))
      } catch {
        usage = emptyUsage()
      }
      try {
        const migrated = await migrateLegacyPricing(usage)
        if (migrated) await queueUsageWrite(usage)
      } catch (error) {
        warnUsage(error)
      }
      usageCache = usage
      return usageCache
    })()
  }
  return usageLoadTask
}

async function writeUsageFile(usage) {
  const path = usagePath()
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(
    directory,
    `.usage.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}.tmp`,
  )
  try {
    await writeFile(
      temporary,
      `${JSON.stringify({ version: USAGE_VERSION, days: usage.days }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

function queueUsageWrite(usage) {
  const snapshot = {
    version: USAGE_VERSION,
    days: JSON.parse(JSON.stringify(usage.days)),
  }
  const task = usageWriteTail.then(
    () => writeUsageFile(snapshot),
    () => writeUsageFile(snapshot),
  )
  usageWriteTail = task.catch(() => {})
  return task
}

function warnUsage(error) {
  const detail = error instanceof Error ? error.message : String(error)
  try {
    console.warn(`model-roles: 写入用量失败：${detail}`)
  } catch {
    // Usage telemetry must never break the request path.
  }
}

function usageTokens(value) {
  const usage = isObject(value) ? value : {}
  return {
    in: usageInt(usage.inputTokens),
    out: usageInt(usage.outputTokens),
    cr: usageInt(usage.cacheReadTokens),
    cw: usageInt(usage.cacheWriteTokens),
  }
}

function usageRecordKey(sessionId, turn, step) {
  return `${sessionId}\u0000${turn}\u0000${step}`
}

function payloadSessionId(payload, frame) {
  const value = payload?.agent?.session?.id
    ?? payload?.session?.id
    ?? payload?.sessionId
    ?? frame?.sessionId
  return value === undefined || value === null ? '' : String(value)
}

function addModelUsage(target, modelKey, tokens) {
  if (!nonEmptyString(modelKey)) return
  if (!isObject(target.byModel)) target.byModel = {}
  if (!isObject(target.byModel[modelKey])) target.byModel[modelKey] = emptyUsageCounter()
  const counter = target.byModel[modelKey]
  counter.calls += 1
  counter.in += tokens.in
  counter.out += tokens.out
  counter.cr += tokens.cr
  counter.cw += tokens.cw
}

function usagePriceSnapshot(modelKey, tokens, billing) {
  if (!nonEmptyString(modelKey)) return null
  const separator = modelKey.indexOf('/')
  if (separator <= 0 || separator >= modelKey.length - 1) return null
  const providerId = modelKey.slice(0, separator)
  const price = isObject(billing.prices) && Object.hasOwn(billing.prices, modelKey)
    ? billing.prices[modelKey]
    : undefined
  const provider = isObject(billing.providers) ? billing.providers[providerId] : undefined
  if (!isObject(price) || !isObject(provider)) return null
  if (
    !isNonNegativeFiniteNumber(price.in)
    || !isNonNegativeFiniteNumber(price.out)
    || !isNonNegativeFiniteNumber(price.cacheRead ?? 0)
    || !isNonNegativeFiniteNumber(price.cacheWrite ?? 0)
  ) {
    return null
  }
  const baseCost = (
    tokens.in * price.in
    + tokens.out * price.out
    + tokens.cr * (price.cacheRead ?? 0)
    + tokens.cw * (price.cacheWrite ?? 0)
  ) / 1e6
  if (!Number.isFinite(baseCost) || baseCost < 0) return null
  const priceCurrency = normalizeCurrencyCode(provider.priceCurrency) || 'USD'
  const groupRatio = isPositiveFiniteNumber(provider.groupRatio) ? provider.groupRatio : 1
  const unitToBase = isPositiveFiniteNumber(provider.unitToBase) ? provider.unitToBase : 1
  return {
    providerId,
    unitName: normalizeUnitName(provider.unitName, priceCurrency),
    units: baseCost * groupRatio,
    amount: baseCost * groupRatio * unitToBase,
  }
}

function addUsagePricing(day, modelKey, tokens, billing) {
  const pricing = ensurePricingUsage(day, billing)
  const snapshot = usagePriceSnapshot(modelKey, tokens, billing)
  if (snapshot === null) {
    pricing.unpriced = usageInt(pricing.unpriced) + 1
    return
  }
  if (!isObject(pricing.byProvider)) pricing.byProvider = {}
  if (!isObject(pricing.byProvider[snapshot.providerId])) {
    pricing.byProvider[snapshot.providerId] = {
      units: 0,
      amount: 0,
      unitName: snapshot.unitName,
    }
  }
  const providerPricing = pricing.byProvider[snapshot.providerId]
  providerPricing.units = roundSixDecimals(pricingNumber(providerPricing.units) + snapshot.units)
  providerPricing.amount = roundSixDecimals(pricingNumber(providerPricing.amount) + snapshot.amount)
  providerPricing.unitName = snapshot.unitName
  pricing.base = roundSixDecimals(pricingNumber(pricing.base) + snapshot.amount)
}

function addMigratedModelCosts(target, byModel, billing) {
  let modelCount = 0
  if (!isObject(byModel)) return modelCount
  for (const [modelKey, counter] of Object.entries(byModel)) {
    if (!nonEmptyString(modelKey) || !isObject(counter)) continue
    modelCount += 1
    const snapshot = usagePriceSnapshot(modelKey, {
      in: usageInt(counter.in),
      out: usageInt(counter.out),
      cr: usageInt(counter.cr),
      cw: usageInt(counter.cw),
    }, billing)
    if (snapshot === null) {
      target.unpricedCalls += usageInt(counter.calls)
      continue
    }
    if (!isObject(target.byProvider[snapshot.providerId])) {
      target.byProvider[snapshot.providerId] = {
        units: 0,
        amount: 0,
        unitName: snapshot.unitName,
      }
    }
    const providerEstimate = target.byProvider[snapshot.providerId]
    providerEstimate.units += snapshot.units
    providerEstimate.amount += snapshot.amount
    providerEstimate.unitName = snapshot.unitName
    target.base += snapshot.amount
  }
  return modelCount
}

function addMigratedBucketCost(target, bucket, billing) {
  const modelCount = addMigratedModelCosts(target, bucket?.byModel, billing)
  if (modelCount === 0) target.unpricedCalls += usageInt(bucket?.calls)
}

function addMigratedRoleCost(target, role, billing) {
  let modelCount = 0
  if (isObject(role?.byRole)) {
    for (const roleCounter of Object.values(role.byRole)) {
      modelCount += addMigratedModelCosts(target, roleCounter?.byModel, billing)
    }
  }
  if (modelCount === 0) target.unpricedCalls += usageInt(role?.calls)
}

function dayCallCount(day) {
  return usageInt(day?.role?.calls) + usageInt(day?.router?.calls) + usageInt(day?.chat?.calls)
}

function shouldMigrateDayPricing(day) {
  if (!isObject(day?.pricing)) return true
  return pricingNumber(day.pricing.base) === 0
    && usageInt(day.pricing.unpriced) === 0
    && dayCallCount(day) > 0
}

async function migrateLegacyPricing(usage) {
  const legacyDays = Object.values(usage?.days ?? {}).filter(shouldMigrateDayPricing)
  if (legacyDays.length === 0) return false
  const billing = await getBillingConfig()
  let migrated = false
  for (const day of legacyDays) {
    const hadPricing = isObject(day?.pricing)
    const previousPricing = hadPricing ? JSON.stringify(day.pricing) : ''
    const estimate = emptyCostEstimate()
    addMigratedRoleCost(estimate, day?.role, billing)
    addMigratedBucketCost(estimate, day?.router, billing)
    addMigratedBucketCost(estimate, day?.chat, billing)
    day.pricing = normalizePricingUsage({
      base: estimate.base,
      unpriced: estimate.unpricedCalls,
      byProvider: estimate.byProvider,
    })
    if (!hadPricing || JSON.stringify(day.pricing) !== previousPricing) migrated = true
  }
  return migrated
}

async function recordUsage(kind, roleKey, value, modelKey = '', countCall = true) {
  try {
    const usage = await loadUsage()
    const day = ensureDayUsage(usage, shanghaiDateKey())
    const tokens = usageTokens(value)
    const pricedCall = (kind === 'role' && USAGE_ROLE_KEYS.includes(roleKey))
      || kind === 'router'
      || kind === 'chat'
    const billing = pricedCall ? await getBillingConfig() : null
    if (pricedCall) ensurePricingUsage(day, billing)
    if (kind === 'role' && USAGE_ROLE_KEYS.includes(roleKey)) {
      day.role.calls += countCall ? 1 : 0
      day.role.in += tokens.in
      day.role.out += tokens.out
      day.role.cr += tokens.cr
      day.role.cw += tokens.cw
      const counter = ensureRoleCounter(day.role.byRole, roleKey)
      counter.calls += countCall ? 1 : 0
      counter.in += tokens.in
      counter.out += tokens.out
      counter.cr += tokens.cr
      counter.cw += tokens.cw
      addModelUsage(counter, modelKey, tokens)
    } else if (kind === 'router') {
      day.router.calls += countCall ? 1 : 0
      day.router.in += tokens.in
      day.router.out += tokens.out
      day.router.cr += tokens.cr
      day.router.cw += tokens.cw
      addModelUsage(day.router, modelKey, tokens)
    } else if (kind === 'chat') {
      if (!isObject(day.chat)) day.chat = emptyModelCounter()
      day.chat.calls += countCall ? 1 : 0
      day.chat.in += tokens.in
      day.chat.out += tokens.out
      day.chat.cr += tokens.cr
      day.chat.cw += tokens.cw
      addModelUsage(day.chat, modelKey, tokens)
    } else if (kind === 'final') {
      if (!isObject(day.final)) day.final = { calls: 0 }
      day.final.calls = usageInt(day.final.calls) + (countCall ? 1 : 0)
    } else {
      return
    }
    if (pricedCall) addUsagePricing(day, modelKey, tokens, billing)
    pruneUsage(usage)
    await queueUsageWrite(usage)
  } catch (error) {
    warnUsage(error)
  }
}

function summarizeCounter(counter) {
  return {
    calls: usageInt(counter?.calls),
    in: usageInt(counter?.in),
    out: usageInt(counter?.out),
    cr: usageInt(counter?.cr),
    cw: usageInt(counter?.cw),
  }
}

function addCounter(target, source) {
  target.calls += usageInt(source?.calls)
  target.in += usageInt(source?.in)
  target.out += usageInt(source?.out)
  target.cr += usageInt(source?.cr)
  target.cw += usageInt(source?.cw)
}

function roundFourDecimals(value) {
  return Math.round(value * 10000) / 10000
}

function emptyCostEstimate() {
  return { base: 0, unpricedCalls: 0, byProvider: {} }
}

function addModelCost(target, modelKey, counter, billing) {
  const price = isObject(billing.prices) && Object.hasOwn(billing.prices, modelKey)
    ? billing.prices[modelKey]
    : undefined
  if (!isObject(price)) {
    target.unpricedCalls += usageInt(counter?.calls)
    return
  }
  const separator = modelKey.indexOf('/')
  const providerId = separator > 0 ? modelKey.slice(0, separator) : ''
  const provider = isObject(billing.providers?.[providerId])
    ? billing.providers[providerId]
    : {}
  const providerRatio = isPositiveFiniteNumber(provider.groupRatio)
    ? provider.groupRatio
    : 1
  const priceCurrency = normalizeCurrencyCode(provider.priceCurrency) || 'USD'
  const unitName = normalizeUnitName(provider.unitName, priceCurrency)
  const unitToBase = isPositiveFiniteNumber(provider.unitToBase)
    ? provider.unitToBase
    : defaultUnitToBase()
  const baseCost = (
    usageInt(counter?.in) * price.in
    + usageInt(counter?.out) * price.out
    + usageInt(counter?.cr) * (price.cacheRead ?? 0)
    + usageInt(counter?.cw) * (price.cacheWrite ?? 0)
  ) / 1e6
  const units = baseCost * providerRatio
  const amount = units * unitToBase
  if (!isObject(target.byProvider[providerId])) {
    target.byProvider[providerId] = { units: 0, unitName, amount: 0 }
  }
  const providerEstimate = target.byProvider[providerId]
  providerEstimate.units += units
  providerEstimate.unitName = unitName
  providerEstimate.amount += amount
  target.base += amount
}

function addBucketCost(target, bucket, billing) {
  if (!isObject(bucket?.byModel)) return
  for (const [modelKey, modelCounter] of Object.entries(bucket.byModel)) {
    addModelCost(target, modelKey, modelCounter, billing)
  }
}

function addRoleCost(target, role, billing) {
  if (!isObject(role?.byRole)) return
  for (const counter of Object.values(role.byRole)) {
    if (!isObject(counter?.byModel)) continue
    for (const [modelKey, modelCounter] of Object.entries(counter.byModel)) {
      addModelCost(target, modelKey, modelCounter, billing)
    }
  }
}

function addSnapshotCost(target, pricing) {
  target.base += pricingNumber(pricing?.base)
  target.unpricedCalls += usageInt(pricing?.unpriced)
  if (!isObject(pricing?.byProvider)) return
  for (const [providerId, providerPricing] of Object.entries(pricing.byProvider)) {
    if (!nonEmptyString(providerId) || !isObject(providerPricing)) continue
    if (!isObject(target.byProvider[providerId])) {
      target.byProvider[providerId] = { units: 0, unitName: 'USD', amount: 0 }
    }
    const providerEstimate = target.byProvider[providerId]
    providerEstimate.units += pricingNumber(providerPricing.units)
    providerEstimate.amount += pricingNumber(providerPricing.amount)
    providerEstimate.unitName = nonEmptyString(providerPricing.unitName)
      ? providerPricing.unitName.trim()
      : providerEstimate.unitName
  }
}

function addDayCost(target, day, billing) {
  if (isObject(day?.pricing)) {
    addSnapshotCost(target, day.pricing)
    return
  }
  addRoleCost(target, day?.role, billing)
  addBucketCost(target, day?.router, billing)
  addBucketCost(target, day?.chat, billing)
}

function finishCostEstimate(estimate) {
  const byProvider = {}
  for (const [providerId, provider] of Object.entries(estimate.byProvider)) {
    byProvider[providerId] = {
      units: roundFourDecimals(provider.units),
      unitName: provider.unitName,
      amount: roundFourDecimals(provider.amount),
    }
  }
  return {
    base: roundFourDecimals(estimate.base),
    unpricedCalls: estimate.unpricedCalls,
    byProvider,
  }
}

function estimateUsageCost(usage, billing, now = new Date()) {
  const todayKey = shanghaiDateKey(now)
  const monthKey = todayKey.slice(0, 7)
  const month = emptyCostEstimate()
  const today = emptyCostEstimate()
  const activeBilling = normalizeBilling(billing)
  for (const [dateKey, day] of Object.entries(usage?.days ?? {})) {
    if (!dateKey.startsWith(monthKey)) continue
    addDayCost(month, day, activeBilling)
    if (dateKey !== todayKey) continue
    addDayCost(today, day, activeBilling)
  }
  return { month: finishCostEstimate(month), today: finishCostEstimate(today) }
}

function usageTotals(role, router, chat) {
  const totals = emptyUsageCounter()
  addCounter(totals, role)
  addCounter(totals, router)
  addCounter(totals, chat)
  return totals
}

function summarizeUsage(usage, settings, now = new Date()) {
  const todayKey = shanghaiDateKey(now)
  const monthKey = todayKey.slice(0, 7)
  const month = {
    role: { ...emptyUsageCounter(), byRole: {} },
    router: emptyUsageCounter(),
    chat: emptyUsageCounter(),
    final: { calls: 0 },
  }
  for (const [dateKey, day] of Object.entries(usage.days)) {
    if (!dateKey.startsWith(monthKey)) continue
    addCounter(month.role, day.role)
    addCounter(month.router, day.router)
    addCounter(month.chat, day.chat)
    month.final.calls += usageInt(day.final?.calls)
    for (const roleKey of USAGE_ROLE_KEYS) {
      if (!isObject(day.role.byRole[roleKey])) continue
      addCounter(ensureRoleCounter(month.role.byRole, roleKey), day.role.byRole[roleKey])
    }
  }
  const today = usage.days[todayKey] ?? emptyDayUsage()
  const todayRole = summarizeCounter(today.role)
  const todayRouter = summarizeCounter(today.router)
  const todayChat = summarizeCounter(today.chat)
  return {
    today: {
      role: todayRole,
      router: todayRouter,
      chat: todayChat,
      final: { calls: usageInt(today.final?.calls) },
      totals: usageTotals(todayRole, todayRouter, todayChat),
    },
    month: {
      ...month,
      totals: usageTotals(month.role, month.router, month.chat),
    },
    dailyLimit: normalizeDailyLimit(settings?.dailyLimit),
    estimate: estimateUsageCost(usage, settings?.billing, now),
  }
}

let sessionPoliciesCache = null
let sessionPoliciesLoadTask = null
let sessionPoliciesWriteTail = Promise.resolve()

function emptySessionPolicies() {
  return { version: 1, sessions: {} }
}

function normalizeSessionPolicies(value) {
  const policies = emptySessionPolicies()
  if (!isObject(value) || !isObject(value.sessions)) return policies
  for (const [sessionId, policy] of Object.entries(value.sessions)) {
    if (!nonEmptyString(sessionId) || !isObject(policy) || typeof policy.roles !== 'boolean') continue
    policies.sessions[sessionId] = { roles: policy.roles }
  }
  return policies
}

async function loadSessionPolicies() {
  if (sessionPoliciesCache !== null) return sessionPoliciesCache
  if (sessionPoliciesLoadTask === null) {
    sessionPoliciesLoadTask = (async () => {
      try {
        sessionPoliciesCache = normalizeSessionPolicies(
          JSON.parse(await readFile(sessionPoliciesPath(), 'utf8')),
        )
      } catch {
        sessionPoliciesCache = emptySessionPolicies()
      }
      return sessionPoliciesCache
    })()
  }
  return sessionPoliciesLoadTask
}

async function writeSessionPoliciesFile(policies) {
  const path = sessionPoliciesPath()
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(
    directory,
    `.sessions.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}.tmp`,
  )
  try {
    await writeFile(
      temporary,
      `${JSON.stringify({ version: 1, sessions: policies.sessions }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

function queueSessionPoliciesWrite(policies) {
  const snapshot = {
    version: 1,
    sessions: JSON.parse(JSON.stringify(policies.sessions)),
  }
  const task = sessionPoliciesWriteTail.then(
    () => writeSessionPoliciesFile(snapshot),
    () => writeSessionPoliciesFile(snapshot),
  )
  sessionPoliciesWriteTail = task.catch(() => {})
  return task
}

async function sessionRolesEnabled(sessionId) {
  const policies = await loadSessionPolicies()
  return policies.sessions[sessionId]?.roles !== false
}

async function setSessionRolesEnabled(sessionId, enabled) {
  const policies = await loadSessionPolicies()
  policies.sessions[sessionId] = { roles: enabled === true }
  await queueSessionPoliciesWrite(policies)
}

async function buildModelOptions(ctx) {
  const providers = []
  for (const provider of ctx.llm.listProviders()) {
    let listed = []
    try {
      listed = await ctx.llm.listModels(provider.id)
    } catch {
      listed = []
    }
    const models = await Promise.all(
      listed.map(async (model) => {
        let efforts = []
        try {
          const info = await ctx.llm.resolveModelInfo(provider.id, model.id)
          const seen = new Set()
          for (const effort of info.reasoning?.efforts ?? []) {
            if (typeof effort?.id === 'string' && effort.id !== '' && !seen.has(effort.id)) {
              seen.add(effort.id)
              efforts.push(effort.id)
            }
          }
        } catch {
          efforts = []
        }
        return { id: model.id, name: model.name || model.id, efforts }
      }),
    )
    providers.push({ id: provider.id, name: provider.name || provider.id, models })
  }
  return { providers }
}

function selectionOf(role) {
  return {
    provider: role.provider,
    model: role.model,
    ...(nonEmptyString(role.reasoningEffort) ? { reasoningEffort: role.reasoningEffort.trim() } : {}),
  }
}

function oneShotIntent(args) {
  if (!isObject(args) || !nonEmptyString(args.material)) {
    throw new Error('material 必须是非空字符串')
  }
  const material = args.material
  if (material.length > MAX_MATERIAL_CHARS) {
    throw new Error(`材料太长（${material.length} 字符），请先摘要到 12 万字符以内`)
  }
  let question = ''
  if (args.question !== undefined && args.question !== null) {
    if (typeof args.question !== 'string') throw new Error('question 必须是字符串')
    question = args.question.trim()
  }
  return { material, question }
}

function sumUsage(total, value) {
  const result = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }
  for (const source of [total, value]) {
    if (!isObject(source)) continue
    if (isFiniteNumber(source.inputTokens)) result.inputTokens += source.inputTokens
    if (isFiniteNumber(source.outputTokens)) result.outputTokens += source.outputTokens
    if (isFiniteNumber(source.cacheReadTokens)) result.cacheReadTokens += source.cacheReadTokens
    if (isFiniteNumber(source.cacheWriteTokens)) result.cacheWriteTokens += source.cacheWriteTokens
  }
  return result
}

function finishReasonText(reason) {
  if (!isObject(reason)) return '未说明'
  if (reason.kind === 'error' || reason.kind === 'aborted') {
    const message = typeof reason.failure?.message === 'string'
      ? reason.failure.message.split('\n')[0].trim().slice(0, 200)
      : ''
    const code = typeof reason.failure?.code === 'string' && reason.failure.code !== ''
      ? reason.failure.code
      : ''
    return [reason.kind, code, message].filter((part) => part !== '').join(': ')
  }
  return String(reason.kind || '未说明')
}

async function streamRoleText(ctx, { selection, system, text, maxTokens, signal }) {
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  if (signal?.aborted) {
    controller.abort(signal.reason)
  } else {
    signal?.addEventListener('abort', onAbort, { once: true })
  }
  const timeout = setTimeout(() => {
    controller.abort(new Error('单次调用超时（240 秒）'))
  }, ONE_SHOT_ATTEMPT_TIMEOUT_MS)
  let answer = ''
  let usage = null
  let finishReason = null
  try {
    for await (const chunk of ctx.llm.stream({
      ...selection,
      maxTokens,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
      signal: controller.signal,
    })) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') answer += chunk.text
      if (chunk?.type === 'usage' && isObject(chunk.usage)) usage = chunk.usage
      if (chunk?.type === 'finish') finishReason = chunk.reason
    }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onAbort)
  }
  return { answer, usage, finishReason }
}

async function runRoleStreamWithRetry(ctx, role, roleKey, system, text, signal) {
  let maxTokens = Math.min(
    Number.isSafeInteger(role.maxTokens) && role.maxTokens > 0
      ? role.maxTokens
      : DEFAULT_ONE_SHOT_MAX_TOKENS,
    MAX_ONE_SHOT_MAX_TOKENS,
  )
  let totalUsage = {}
  let lastFinishReason = null
  for (let attempt = 1; attempt <= ONE_SHOT_MAX_ATTEMPTS; attempt += 1) {
    const { answer, usage, finishReason } = await streamRoleText(ctx, {
      selection: selectionOf(role),
      system,
      text,
      maxTokens,
      signal,
    })
    totalUsage = sumUsage(totalUsage, usage)
    lastFinishReason = finishReason
    if (answer.trim().length > 0) {
      await recordUsage('role', roleKey, totalUsage, `${role.provider}/${role.model}`, false)
      return answer
    }
    if (signal?.aborted) throw new Error('已取消')
    if (attempt >= ONE_SHOT_MAX_ATTEMPTS) break
    if (finishReason?.kind === 'max-tokens') {
      if (maxTokens >= MAX_ONE_SHOT_MAX_TOKENS) break
      maxTokens = Math.min(maxTokens * 2, MAX_ONE_SHOT_MAX_TOKENS)
      continue
    }
    await new Promise((resolve) => setTimeout(resolve, ONE_SHOT_RETRY_DELAY_MS))
  }
  await recordUsage('role', roleKey, totalUsage, `${role.provider}/${role.model}`, false)
  throw new Error(`${roleKey}: 没有返回文本（结束原因：${finishReasonText(lastFinishReason)}）`)
}

async function runOneShotRole(ctx, roleKey, args, exec) {
  const { material, question } = oneShotIntent(args)
  const settings = await readSettings()
  const role = settings[roleKey]
  if (!isConfiguredRole(role)) throw unconfiguredError(roleKey)
  await consumeDailyRoleCall(settings, roleKey)

  const text = question ? `${material}\n\n问题：${question}` : material
  return runRoleStreamWithRetry(ctx, role, roleKey, ONE_SHOT_SYSTEMS[roleKey], text, exec.signal)
}

function routerSystem(roleKeys) {
  return `你是分流器。只根据用户这一句话判断本轮该先走哪个角色。只输出一行 JSON：{"role":"diagnose|review|verify_facts|final|quick|none","reason":"不超过20字"}。
- diagnose：报告错误、异常、不一致、失败、卡顿、不对、崩溃、报错，需要排查
- review：要评审计划、方案、评估、任务拆分、代码改动
- verify_facts：要核对事实、数字、引用、版本、外部结论
- final：要写给人看的成品（报告、邮件、文档、答复草稿）
- quick：短小独立的任务（翻译、摘要、分类、格式转换、短问答）
- none：普通对话或拿不准
可选角色：${roleKeys.join('、')}。只输出 JSON，不要解释。`
}

function routerInstruction(role) {
  return ROUTER_ROLE_INSTRUCTIONS[role]
}

function configuredRouterRoles(settings) {
  return ROLE_KEYS.filter((roleKey) => isConfiguredRole(settings[roleKey]))
}

function userTextFromMessages(messages) {
  const parts = []
  for (const message of messages) {
    if (message?.source?.kind !== 'user') continue
    const content = Array.isArray(message.content) ? message.content : []
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n').slice(0, 2000)
}

function parseRouterDecision(raw, allowedRoles) {
  const match = typeof raw === 'string' ? raw.match(/\{[\s\S]*?\}/) : null
  if (match === null) return { role: 'none', reason: '' }
  try {
    const parsed = JSON.parse(match[0])
    const role = typeof parsed?.role === 'string' && allowedRoles.has(parsed.role)
      ? parsed.role
      : 'none'
    return {
      role,
      reason: typeof parsed?.reason === 'string' ? parsed.reason.trim() : '',
    }
  } catch {
    return { role: 'none', reason: '' }
  }
}

async function classifyRoute(ctx, settings, userText, signal) {
  const roleKeys = configuredRouterRoles(settings)
  const allowedRoles = new Set(roleKeys)
  if (!isConfiguredRole(settings.quick) || !ROUTER_ACTION_ROLES.some((role) => allowedRoles.has(role))) {
    return { role: 'none', reason: '', raw: '' }
  }

  let raw = ''
  let latestUsage = null
  try {
    for await (const chunk of ctx.llm.stream({
      ...selectionOf(settings.quick),
      maxTokens: 120,
      system: routerSystem(roleKeys),
      messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
      signal,
    })) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text
      if (chunk?.type === 'usage' && isObject(chunk.usage)) latestUsage = chunk.usage
    }
    await recordUsage('router', null, latestUsage ?? {}, `${settings.quick.provider}/${settings.quick.model}`)
    return { ...parseRouterDecision(raw, allowedRoles), raw }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    reportWarning(ctx, new Error(`路由判定失败：${detail}`))
    return { role: 'none', reason: '', raw }
  }
}

function roleArgument(args) {
  if (!isObject(args) || !SWITCH_ROLES.includes(args.role)) {
    throw new Error('switch_role: role 必须是 final')
  }
  return args.role
}

function questionArgument(args) {
  if (!isObject(args) || !nonEmptyString(args.question)) {
    throw new Error('quick_answer: question 必须是非空字符串')
  }
  return args.question
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') throw new Error('请求体为空')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('请求体不是有效 JSON')
  }
}

function sendJson(res, status, value) {
  if (res.headersSent) return
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  res.end(JSON.stringify(value))
}

function failHttp(res, status, message) {
  sendJson(res, status, { error: message })
}

function requestHeader(req, name) {
  const headers = isObject(req?.headers) ? req.headers : {}
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && typeof value === 'string') return value
  }
  return ''
}

function requireSameOrigin(req, res) {
  const origin = requestHeader(req, 'origin').trim()
  if (origin === '') return true
  if (origin.toLowerCase() === 'null') {
    failHttp(res, 403, '请求来源为 null，已拒绝。')
    return false
  }
  const host = requestHeader(req, 'host').trim()
  if (host === '') {
    failHttp(res, 403, '请求缺少 Host，已拒绝。')
    return false
  }

  let originHost = ''
  try {
    originHost = new URL(origin).host
  } catch {
    originHost = ''
  }
  if (originHost === '' || originHost.toLowerCase() !== host.toLowerCase()) {
    failHttp(res, 403, '请求来源与 Host 不一致，已拒绝。')
    return false
  }
  return true
}

function reportWarning(ctx, error) {
  const message = error instanceof Error ? error.message : String(error)
  try {
    if (typeof ctx.logger?.warn === 'function') {
      ctx.logger.warn(message)
    } else {
      console.warn(message)
    }
  } catch {
    console.warn(message)
  }
}

export async function apply(ctx, config) {
  void config

  await getBillingConfig()

  const token = randomBytes(24).toString('base64url')
  // sessionId -> selections captured at switch time. Keeping the target here
  // means a settings edit during the turn cannot redirect the automatic return.
  const pendingReturns = new Map()
  const roleToolDisposers = new Map()
  const roleToolRegistry = new AgentToolRegistry()
  let disposeBillingTool = () => {}
  let disposeAgentToolsInclude = () => {}
  let disposeAgentCreated = () => {}
  const verifyTracker = createTurnVerifyTracker()
  let currentSettings = normalizeSettings(undefined)

  const syncToolRegistration = (key, shouldRegister, register) => {
    const isRegistered = roleToolDisposers.has(key)
    if (shouldRegister && !isRegistered) {
      const dispose = register()
      roleToolDisposers.set(key, typeof dispose === 'function' ? dispose : () => {})
    } else if (!shouldRegister && isRegistered) {
      roleToolDisposers.get(key)()
      roleToolDisposers.delete(key)
    }
  }

  const syncRoleTools = (settings) => {
    currentSettings = settings
    for (const roleKey of ONE_SHOT_ROLE_KEYS) {
      syncToolRegistration(roleKey, isConfiguredRole(settings[roleKey]), () => roleToolRegistry.register({
        name: roleKey,
        description: ONE_SHOT_DESCRIPTIONS[roleKey],
        parameters: {
          type: 'object',
          properties: {
            material: {
              type: 'string',
              description: '整理好的材料，例如文件内容、diff、命令输出或证据；上限 12 万字符。',
            },
            question: {
              type: 'string',
              description: '可选：希望它重点回答的问题。',
            },
          },
          required: ['material'],
          additionalProperties: false,
        },
        output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
        async execute(args, exec) {
          return runOneShotRole(ctx, roleKey, args, exec)
        },
      }))
    }

    syncToolRegistration('final', isConfiguredRole(settings.final), () => roleToolRegistry.register({
      name: 'switch_role',
      description: '只把下一步会话模型切成成稿（final）；本回合结束会切回切换前的模型。',
      parameters: {
        type: 'object',
        properties: {
          role: { type: 'string', enum: SWITCH_ROLES, description: '下一步继续工作的角色，目前只有 final。' },
        },
        required: ['role'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        const roleKey = roleArgument(args)
        const latest = await readSettings()
        const role = latest[roleKey]
        if (!isConfiguredRole(role)) throw unconfiguredError(roleKey)
        const agent = exec.agent
        if (agent === undefined) throw new Error('switch_role 需要调用方 Agent')

        const options = agent.options
        const fallback = isObject(options)
          && nonEmptyString(options.provider)
          && nonEmptyString(options.model)
          && nonEmptyString(options.reasoningEffort)
          ? {
              provider: options.provider.trim(),
              model: options.model.trim(),
              reasoningEffort: options.reasoningEffort.trim(),
            }
          : undefined
        const previous = agent.model.current() ?? fallback

        const selection = selectionOf(role)
        // Preflight before mutating the live session, so a bad route leaves no half switch.
        await ctx.llm.resolveCallConfig(selection, exec.signal)
        exec.signal?.throwIfAborted?.()
        agent.model.select(selection)
        await recordUsage('final', null, {}, '', true)

        const sessionId = String(agent.session.id)
        if (isConfiguredRole(previous)) {
          pendingReturns.set(sessionId, { source: selection, returnTo: previous })
        } else {
          pendingReturns.delete(sessionId)
        }

        const returnText = isConfiguredRole(previous)
          ? `本回合结束会自动切回切换前的模型（${previous.provider}/${previous.model}）`
          : '切换前模型未知，不会自动切回'
        return `下一步由 ${role.provider}/${role.model} 继续；${returnText}`
      },
    }))

    syncToolRegistration('quick', isConfiguredRole(settings.quick), () => roleToolRegistry.register({
      name: 'quick_answer',
      description: '直调快模型处理短任务：不建子会话、不带工具、不查证；适合翻译、摘要、分类、格式转换和短问答。需要查网页、读文件或改代码时不要用。',
      parameters: {
        type: 'object',
        properties: { question: { type: 'string', description: '要交给快模型处理的短任务或问题。' } },
        required: ['question'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        const question = questionArgument(args)
        const latest = await readSettings()
        const quick = latest.quick
        if (!isConfiguredRole(quick)) throw unconfiguredError('quick')

        let answer = ''
        let latestUsage = null
        for await (const chunk of ctx.llm.stream({
          provider: quick.provider,
          model: quick.model,
          ...(nonEmptyString(quick.reasoningEffort) ? { reasoningEffort: quick.reasoningEffort.trim() } : {}),
          maxTokens: Number.isSafeInteger(quick.maxTokens) && quick.maxTokens > 0 ? quick.maxTokens : 4000,
          system: QUICK_SYSTEM,
          messages: [{ role: 'user', content: [{ type: 'text', text: question }] }],
          signal: exec.signal,
        })) {
          if (chunk.type === 'text-delta') answer += chunk.text
          if (chunk?.type === 'usage' && isObject(chunk.usage)) latestUsage = chunk.usage
        }
        if (answer.trim().length === 0) throw new Error('quick_answer: 快模型没有返回文本')
        await recordUsage('role', 'quick', latestUsage ?? {}, `${quick.provider}/${quick.model}`)
        return answer
      },
    }))
  }

  const syncAgentTools = async (agent) => {
    const sessionId = agent?.session?.id
    if (sessionId === undefined || sessionId === null) return
    let enabled = false
    try {
      enabled = await sessionRolesEnabled(String(sessionId))
    } catch (error) {
      reportWarning(ctx, error)
    }
    const names = enabled
      ? roleToolRegistry.getAll().map((tool) => tool.name)
      : []
    try {
      roleToolRegistry.set(agent, names)
    } catch (error) {
      reportWarning(ctx, error)
    }
  }

  const syncAllAgents = async () => {
    let agents = []
    try {
      agents = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []
    } catch (error) {
      reportWarning(ctx, error)
      return
    }
    await Promise.all([...agents].map((agent) => syncAgentTools(agent)))
  }

  const findAgentBySessionId = (sessionId) => {
    try {
      if (typeof ctx.agents?.get === 'function') {
        const agent = ctx.agents.get(sessionId)
        if (agent !== undefined) return agent
      }
    } catch (error) {
      reportWarning(ctx, error)
    }
    try {
      const agents = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []
      return agents.find((agent) => String(agent?.session?.id) === sessionId)
    } catch (error) {
      reportWarning(ctx, error)
      return undefined
    }
  }

  ctx.systemPrompt.section({
    name: 'model-roles',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT'),
    text: () => buildModelRolesPrompt(currentSettings),
  })

  disposeBillingTool = roleToolRegistry.register({
    name: 'billing',
    description: '获取或保存模型计费价格，不调用模型、不花钱。action=fetch 用 GET 抓取 new-api / one-api 价格 JSON（10 秒超时）并返回解析结果，不写配置；价格单位跟随该供应商标价币种，不在工具内换算。中转站可优先用它抓 /api/pricing。action=set 校验并合并写入 provider/model 价格，保留其它计费配置。官方供应商价格页不是 new-api JSON 时，先用 web 工具查官方价，再用 action=set 写入。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['fetch', 'set'], description: 'fetch=抓取并解析价格；set=校验并保存价格。' },
        url: { type: 'string', description: 'action=fetch 时必填的 http(s) 价格 JSON 地址。' },
        prices: {
          type: 'object',
          description: 'action=set 时必填；键为 provider/model，值为 in/out/cacheRead/cacheWrite 单价，单位跟随该供应商的 priceCurrency。',
          additionalProperties: {
            type: 'object',
            properties: {
              in: { type: 'number' },
              out: { type: 'number' },
              cacheRead: { type: 'number' },
              cacheWrite: { type: 'number' },
            },
            required: ['in', 'out'],
            additionalProperties: false,
          },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value),
      }],
    },
    async execute(args) {
      if (!isObject(args)) throw new Error('billing 参数必须是对象')
      if (args.action === 'fetch') {
        if (!nonEmptyString(args.url)) throw new Error('billing fetch 需要 url')
        const url = normalizePricingUrl(args.url)
        if (url === '') throw pricingRequestError('billing fetch 的 url 必须是 http(s) 地址', 400)
        const prices = await fetchPricingUrl(url)
        return { prices }
      }
      if (args.action === 'set') {
        const prices = validatePriceEntries(args.prices)
        const settings = await readSettings()
        const billing = {
          ...settings.billing,
          prices: { ...settings.billing.prices, ...prices },
        }
        await writeSettings({
          ...settings,
          billing,
        })
        cacheBillingConfig(billing)
        return { ok: true, saved: Object.keys(prices).length }
      }
      throw new Error('billing action 必须是 fetch 或 set')
    },
  })

  const requestModels = new Map()
  const chatAttempts = new Map()

  ctx.on('agent/request', async (payload, next) => {
    const config = await next()
    try {
      const sessionId = payloadSessionId(payload)
      const provider = nonEmptyString(config?.provider) ? config.provider.trim() : ''
      const model = nonEmptyString(config?.model) ? config.model.trim() : ''
      if (sessionId !== '' && provider !== '' && model !== '') {
        const key = usageRecordKey(sessionId, payload?.turn, payload?.step)
        requestModels.set(key, `${provider}/${model}`)
        while (requestModels.size > MAX_USAGE_MODEL_ENTRIES) {
          const oldestKey = requestModels.keys().next().value
          requestModels.delete(oldestKey)
        }
      }
    } catch {
      // Usage telemetry must never alter request routing.
    }
    return config
  })

  ctx.on('agent/assistant-stream', async (payload) => {
    try {
      const frame = isObject(payload?.frame) ? payload.frame : payload
      const attemptId = frame?.attemptId ?? payload?.attemptId
      if (attemptId === undefined || attemptId === null) return
      const attemptKey = String(attemptId)

      if (frame?.type === 'start') {
        chatAttempts.set(attemptKey, {
          sessionId: payloadSessionId(payload, frame),
          turn: payload?.turn ?? frame?.turn,
          step: payload?.step ?? frame?.step,
          usage: null,
        })
        return
      }

      const attempt = chatAttempts.get(attemptKey)
      if (frame?.type === 'chunk') {
        if (attempt !== undefined && frame.chunk?.type === 'usage' && isObject(frame.chunk.usage)) {
          const current = isObject(attempt.usage) ? attempt.usage : {}
          const chunkUsage = frame.chunk.usage
          attempt.usage = {
            inputTokens: usageInt(current.inputTokens) + usageInt(chunkUsage.inputTokens),
            outputTokens: usageInt(current.outputTokens) + usageInt(chunkUsage.outputTokens),
            cacheReadTokens: usageInt(current.cacheReadTokens) + usageInt(chunkUsage.cacheReadTokens),
            cacheWriteTokens: usageInt(current.cacheWriteTokens) + usageInt(chunkUsage.cacheWriteTokens),
          }
        }
        return
      }

      if (frame?.type !== 'end') return
      chatAttempts.delete(attemptKey)
      if (attempt === undefined) return
      const outcome = frame.outcome ?? payload?.outcome
      if (outcome?.kind !== 'committed' || !isObject(attempt.usage)) return
      const modelKey = requestModels.get(
        usageRecordKey(attempt.sessionId, attempt.turn, attempt.step),
      ) ?? ''
      await recordUsage('chat', null, attempt.usage, modelKey)
    } catch {
      // Usage telemetry must never break assistant streaming.
    }
  })

  ctx.effect(() => () => {
    requestModels.clear()
    chatAttempts.clear()
  }, 'model-roles: usage maps')

  disposeAgentCreated = ctx.on('agent/created', async ({ agent }) => {
    try {
      await syncAgentTools(agent)
    } catch (error) {
      reportWarning(ctx, error)
    }
  })

  try {
    syncRoleTools(await readSettings())
  } catch (error) {
    reportWarning(ctx, error)
  }
  disposeAgentToolsInclude = ctx.tools.include(roleToolRegistry)
  await syncAllAgents()

  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const messages = Array.isArray(payload?.messages) ? payload.messages : []
      const hasUserMessage = messages.some((message) => message?.source?.kind === 'user')
      const sessionId = payload?.agent?.session?.id === undefined
        ? ''
        : String(payload.agent.session.id)
      if (
        payload?.step === 1
        && (payload.agent?.session?.header?.delegationDepth ?? 0) === 0
        && hasUserMessage
        && sessionId !== ''
        && (await sessionRolesEnabled(sessionId)) === true
      ) {
        const settings = await readSettings()
        if (
          settings.router?.enabled === true
          && isConfiguredRole(settings.quick)
          && ROUTER_ACTION_ROLES.some((role) => isConfiguredRole(settings[role]))
        ) {
          const timeoutSignal = AbortSignal.timeout(ROUTER_TIMEOUT_MS)
          const signal = payload.signal === undefined
            ? timeoutSignal
            : AbortSignal.any([payload.signal, timeoutSignal])
          const decision = await classifyRoute(ctx, settings, userTextFromMessages(messages), signal)
          const instruction = routerInstruction(decision.role)
          if (decision.role !== 'none' && instruction !== undefined) {
            const hintText = `<system-reminder>\n本轮路由判定：${decision.role}（${decision.reason || '快速判定'}）。本流程要求：第一步先调用 ${instruction.toolName}。${instruction.hint}。只有你确认判定与本轮无关时，才说明理由后继续。\n</system-reminder>`
            const hintMessage = {
              id: randomUUID(),
              role: 'user',
              content: [{ type: 'text', text: hintText }],
              source: { kind: 'model-roles-route', role: decision.role, reason: decision.reason },
            }
            return { kind: 'enter', messages: [...messages, hintMessage] }
          }
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      reportWarning(ctx, new Error(`pre-step 路由注入失败：${detail}`))
    }
    return next()
  })

  ctx.on('session/event', (session, event) => {
    try {
      verifyTracker.observeSessionEvent(session, event)
    } catch {
      // Verification tracking must never interfere with session event publication.
    }
  })

  ctx.on('session/disposed', (session) => {
    if (session?.id !== undefined && session?.id !== null) {
      verifyTracker.deleteSession(session.id)
    }
  })

  ctx.effect(() => () => verifyTracker.clear(), 'model-roles: auto-verify tracker')

  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    const steered = await runAutoVerifyOnTurnStopping({
      ctx,
      agent,
      signal,
      tracker: verifyTracker,
      readSettings,
      sessionRolesEnabled,
      isConfiguredRole,
      consumeDailyRoleCall,
      callReviewModel: (innerCtx, role, system, material, innerSignal) => runRoleStreamWithRetry(
        innerCtx,
        role,
        'review',
        system,
        material,
        innerSignal,
      ),
      reportWarning,
    })
    if (steered) return

    const sessionId = String(agent.session.id)
    const pending = pendingReturns.get(sessionId)
    if (pending === undefined) return

    try {
      const current = agent.model.current()
      if (
        current !== undefined
        && current.provider === pending.source.provider
        && current.model === pending.source.model
      ) {
        agent.model.select(pending.returnTo)
      }
    } catch {
      // Returning is a finishing enhancement; never break the agent event bus.
    } finally {
      pendingReturns.delete(sessionId)
    }
  })

  ctx.effect(() => () => pendingReturns.clear(), 'model-roles: pending returns')

  ctx.effect(() => () => {
    for (const dispose of roleToolDisposers.values()) dispose()
    roleToolDisposers.clear()
    disposeBillingTool()
    disposeBillingTool = () => {}
    if (typeof disposeAgentCreated === 'function') disposeAgentCreated()
    disposeAgentCreated = () => {}
    if (typeof disposeAgentToolsInclude === 'function') disposeAgentToolsInclude()
    disposeAgentToolsInclude = () => {}
  }, 'model-roles: role tools')

  const settingsHandler = async (req, res) => {
    if (req.headers[TOKEN_HEADER] !== token) {
      failHttp(res, 401, '设置令牌无效')
      return
    }

    if (req.method === 'GET') {
      try {
        const [settings, options, usage] = await Promise.all([
          readSettings(),
          buildModelOptions(ctx),
          loadUsage(),
        ])
        sendJson(res, 200, {
          settings,
          options,
          usage: summarizeUsage(usage, settings),
        })
      } catch (error) {
        failHttp(res, 500, error instanceof Error ? error.message : '读取模型设置失败')
      }
      return
    }

    if (req.method !== 'POST') {
      failHttp(res, 405, '只接受 GET 或 POST')
      return
    }
    if (!requireSameOrigin(req, res)) return

    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      failHttp(res, 400, error instanceof Error ? error.message : '请求无法解析')
      return
    }

    let settings
    try {
      settings = validateSettingsInput(body)
    } catch (error) {
      failHttp(res, 400, error instanceof Error ? error.message : '设置格式不正确')
      return
    }

    try {
      await writeSettings(settings)
      cacheBillingConfig(settings.billing)
      syncRoleTools(settings)
      await syncAllAgents()
    } catch (error) {
      failHttp(res, 500, error instanceof Error ? error.message : '保存模型设置失败')
      return
    }
    sendJson(res, 200, { ok: true })
  }

  const pricingFetchHandler = async (req, res) => {
    if (req.headers[TOKEN_HEADER] !== token) {
      failHttp(res, 401, '设置令牌无效')
      return
    }
    if (req.method !== 'GET') {
      failHttp(res, 405, '只接受 GET')
      return
    }

    let provider = ''
    let requestedUrl
    try {
      const requestUrl = new URL(req.url ?? PRICING_FETCH_ROUTE, 'http://localhost')
      provider = requestUrl.searchParams.get('provider') ?? ''
      requestedUrl = requestUrl.searchParams.get('url')
    } catch {
      provider = ''
    }
    provider = provider.trim()
    if (provider === '') {
      failHttp(res, 400, 'provider 必须是非空字符串')
      return
    }

    try {
      const result = await fetchProviderPricing(provider, requestedUrl)
      sendJson(res, 200, {
        provider,
        prices: result.prices,
        stats: result.stats,
        url: result.url,
        savedUrl: result.savedUrl,
        urlSaved: result.urlSaved,
      })
    } catch (error) {
      failHttp(
        res,
        Number.isInteger(error?.statusCode) ? error.statusCode : 500,
        error instanceof Error ? error.message : '获取价格失败',
      )
    }
  }

  const pricingAiHandler = async (req, res) => {
    if (req.headers[TOKEN_HEADER] !== token) {
      failHttp(res, 401, '设置令牌无效')
      return
    }
    if (req.method !== 'POST') {
      failHttp(res, 405, '只接受 POST')
      return
    }

    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      failHttp(res, 400, error instanceof Error ? error.message : '请求无法解析')
      return
    }
    if (!isObject(body) || !nonEmptyString(body.provider)) {
      failHttp(res, 400, 'provider 必须是非空字符串')
      return
    }
    const provider = body.provider.trim()

    try {
      const settings = await readSettings()
      const providerBilling = settings.billing.providers[provider]
      const savedUrl = typeof providerBilling?.pricingUrl === 'string'
        ? providerBilling.pricingUrl.trim()
        : ''
      const overrideUrl = validatePricingRequestUrl(body.url)
      const url = overrideUrl !== '' ? overrideUrl : savedUrl
      if (url === '') throw pricingRequestError('该供应商未配置价格页地址', 400)
      const result = await lookupPricingWithAi(ctx, settings, url)
      sendJson(res, 200, {
        provider,
        prices: result.prices,
        stats: result.stats,
        status: result.status,
        method: result.method,
        message: result.message,
        suggestedUrl: result.suggestedUrl,
        url,
        savedUrl,
        urlSaved: url === savedUrl,
      })
    } catch (error) {
      failHttp(
        res,
        Number.isInteger(error?.statusCode) ? error.statusCode : 500,
        error instanceof Error ? error.message : 'AI 查价失败',
      )
    }
  }

  const sessionPolicyHandler = async (req, res) => {
    if (req.headers[TOKEN_HEADER] !== token) {
      failHttp(res, 401, '设置令牌无效')
      return
    }

    if (req.method === 'GET') {
      let sessionId = ''
      try {
        sessionId = new URL(req.url ?? SESSION_POLICY_ROUTE, 'http://localhost')
          .searchParams.get('sessionId') ?? ''
      } catch {
        sessionId = ''
      }
      if (!nonEmptyString(sessionId)) {
        failHttp(res, 400, 'sessionId 必须是非空字符串')
        return
      }
      try {
        sendJson(res, 200, {
          sessionId,
          enabled: await sessionRolesEnabled(sessionId),
        })
      } catch (error) {
        failHttp(res, 500, error instanceof Error ? error.message : '读取会话策略失败')
      }
      return
    }

    if (req.method !== 'POST') {
      failHttp(res, 405, '只接受 GET 或 POST')
      return
    }
    if (!requireSameOrigin(req, res)) return

    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      failHttp(res, 400, error instanceof Error ? error.message : '请求无法解析')
      return
    }
    if (!isObject(body) || !nonEmptyString(body.sessionId)) {
      failHttp(res, 400, 'sessionId 必须是非空字符串')
      return
    }
    if (typeof body.enabled !== 'boolean') {
      failHttp(res, 400, 'enabled 必须是布尔值')
      return
    }

    try {
      await setSessionRolesEnabled(body.sessionId, body.enabled)
      const agent = findAgentBySessionId(body.sessionId)
      if (agent !== undefined) await syncAgentTools(agent)
      sendJson(res, 200, { ok: true, enabled: body.enabled })
    } catch (error) {
      failHttp(res, 500, error instanceof Error ? error.message : '保存会话策略失败')
    }
  }

  ctx.effect(() => {
    // The webserver keys exact routes by path, so GET and POST deliberately share
    // one handler instead of registering the same path twice.
    const disposeRoute = ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: SETTINGS_ROUTE,
      handler: settingsHandler,
    })
    const disposePricingRoute = ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: PRICING_FETCH_ROUTE,
      handler: pricingFetchHandler,
    })
    const disposePricingAiRoute = ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: PRICING_AI_ROUTE,
      handler: pricingAiHandler,
    })
    const disposeSessionPolicyRoute = ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: SESSION_POLICY_ROUTE,
      handler: sessionPolicyHandler,
    })
    const meta = `<meta name="${TOKEN_META}" content="${token}">`
    const disposeTap = ctx.webServer.tapIndex((html) => {
      if (html.includes(`name="${TOKEN_META}"`)) return html
      return /<\/head>/i.test(html)
        ? html.replace(/<\/head>/i, `${meta}</head>`)
        : `${meta}${html}`
    })
    return () => {
      disposeTap()
      disposeRoute()
      disposePricingRoute()
      disposePricingAiRoute()
      disposeSessionPolicyRoute()
    }
  }, 'model-roles: settings route')

}
