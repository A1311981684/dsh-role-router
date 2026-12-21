window.__ModuleLoader__.load({
  id: 'dsh-role-router',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement

    const TOKEN_META = 'dsh-model-roles-token'
    const TOKEN_HEADER = 'x-dsh-model-roles-token'
    const SETTINGS_URL = './model-roles/settings'
    const PRICING_FETCH_URL = './model-roles/pricing/fetch'
    const PRICING_AI_URL = './model-roles/pricing/ai'
    const SESSION_POLICY_URL = './model-roles/session-policy'

    const ROLES = [
      {
        key: 'final',
        label: '成稿',
        description: '最终成品；switch_role(final) 使用，回合结束切回切换前的模型。',
        positioning: '把最终交付物写成给人看的样子，是本会话里唯一会临时切到高级模型的角色。',
        suitable: '报告、邮件、文档、提测说明、对外答复、需要正式文风的成品。',
        avoid: '日常聊天、内部工具输出、改代码、边查边写的中间稿。',
        selectionHint: '选择质量优先的旗舰模型；只在这一步切换，平时不占用。',
      },
      {
        key: 'quick',
        label: '快速回答',
        description: '短翻译、摘要、分类和短问答；quick_answer 使用。',
        positioning: '一次性快模型处理短任务，不查证、不动文件、不写代码。',
        suitable: '翻译、摘要、分类、格式转换、短问答。',
        avoid: '需要读文件/查网页/跑命令的任务，需要事实核验的内容。',
        selectionHint: '选择便宜、响应快的模型，适合短任务。',
      },
      {
        key: 'verify_facts',
        label: '事实核验',
        description: '单次调用：先整理要核对的事实和证据再调；不会自己读文件或跑命令。',
        positioning: '只根据你给的材料核对事实，返回 claim/verdict/evidence/fix 四栏。',
        suitable: '成品里的数字、日期、引用、版本号、政策、外部结论。',
        avoid: '纯代码改动（跑测试就是校验）、没有材料依据的猜测。',
        selectionHint: '便宜且准确即可；对外重要文档可以用更高质量的模型。',
      },
      {
        key: 'review',
        label: '复核',
        description: '单次调用：先整理计划、改动和证据再调；不会自己读文件或跑命令。',
        positioning: '独立找缺漏和风险，只给问题清单，不改写。',
        suitable: '计划/评估/方案拍板前、数据结论、代码 diff、派活前的任务拆分、发布清单。',
        avoid: '日常小改、没有明确验收标准时的泛泛而谈。',
        selectionHint: '优先质量；复核错判的代价通常高于模型差价。',
      },
      {
        key: 'diagnose',
        label: '诊断',
        description: '单次调用：先自己取证，把证据整理成文本再调；不会自己查。',
        positioning: '根据你整理好的证据给根因假设、证据和下一步检查。',
        suitable: '报错、异常数据、线上事故、流程卡住，且主模型已完成取证。',
        avoid: '还没取证就调用；需要它自己跑命令/读文件（它不会）。',
        selectionHint: '复杂根因用质量优先的模型；简单问题可以用便宜模型。',
      },
    ]

    const MAX_TOKEN_PLACEHOLDERS = {
      final: '',
      quick: '4000',
      verify_facts: '16000',
      review: '4000',
      diagnose: '20000',
    }

    const DEFAULT_BILLING = {
      baseCurrency: 'USD',
      currencies: [
        { code: 'USD', symbol: '$', decimals: '2' },
        { code: 'CNY', symbol: '¥', decimals: '2' },
      ],
      providers: [],
      prices: [],
    }

    const styles = {
      root: {
        padding: '4px 0 20px',
        color: 'var(--dsw-alias-label-primary, #171717)',
      },
      header: {
        marginBottom: 16,
      },
      description: {
        margin: 0,
        fontSize: 11,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      section: {
        marginTop: 16,
      },
      sectionHead: {
        display: 'flex',
        alignItems: 'baseline',
        gap: 8,
        flexWrap: 'wrap',
        marginBottom: 8,
      },
      sectionTitle: {
        margin: 0,
        fontSize: 12,
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, #171717)',
      },
      sectionHint: {
        fontSize: 11,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      roleGrid: {
        display: 'grid',
        gap: 10,
      },
      roleCard: {
        boxSizing: 'border-box',
        padding: '12px 14px',
        border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
        borderRadius: 10,
        background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.05))',
      },
      roleHead: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap',
      },
      roleTitleRow: {
        display: 'flex',
        alignItems: 'baseline',
        gap: 8,
        flexWrap: 'wrap',
        minWidth: 0,
      },
      roleLabel: {
        fontSize: 12,
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, #171717)',
      },
      roleDescription: {
        fontSize: 11,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      currentModel: {
        maxWidth: 260,
        fontSize: 11,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary, #666)',
        textAlign: 'right',
        overflowWrap: 'anywhere',
      },
      guidance: {
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 0,
        marginTop: 10,
      },
      guidanceLine: {
        fontSize: 11.5,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary, #666)',
        overflowWrap: 'anywhere',
      },
      guidanceLabel: {
        fontWeight: 600,
      },
      fields: {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
        gap: 8,
        marginTop: 10,
      },
      field: {
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 0,
      },
      fieldLabel: {
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      control: {
        boxSizing: 'border-box',
        width: '100%',
        minHeight: 30,
        padding: '5px 8px',
        border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
        borderRadius: 6,
        background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,.08))',
        color: 'var(--dsw-alias-label-primary, #171717)',
        font: 'inherit',
        fontSize: 12,
      },
      disabledControl: {
        cursor: 'not-allowed',
        opacity: 0.55,
      },
      metricGrid: {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
        gap: 8,
      },
      metricCard: {
        padding: 10,
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.05))',
      },
      metricLabel: {
        marginBottom: 3,
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      metricValue: {
        fontSize: 16,
        fontWeight: 600,
        lineHeight: 1.35,
        color: 'var(--dsw-alias-label-primary, #171717)',
      },
      metricSub: {
        marginTop: 2,
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      progressWrap: {
        marginTop: 12,
      },
      progressLabel: {
        marginBottom: 5,
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      progressTrack: {
        height: 6,
        overflow: 'hidden',
        borderRadius: 999,
        background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,.1))',
      },
      progressFill: {
        height: '100%',
        borderRadius: 999,
        background: 'var(--dsw-alias-state-business-primary, #4d6bfe)',
      },
      providerGrid: {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        marginBottom: 12,
      },
      currencyTable: {
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        marginBottom: 8,
      },
      currencyHeader: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 8,
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      currencyRow: {
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
      },
      currencyCodeInput: {
        flex: '0 1 120px',
        minWidth: 100,
      },
      currencySymbolInput: {
        flex: '0 1 100px',
        minWidth: 80,
      },
      currencyDecimalsInput: {
        flex: '0 0 92px',
        width: 92,
      },
      providerRow: {
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'flex-end',
        flexWrap: 'wrap',
        gap: 8,
        padding: 10,
        border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.05))',
      },
      providerActions: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        flexWrap: 'wrap',
      },
      subsectionTitle: {
        margin: '0 0 6px',
        fontSize: 12,
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, #171717)',
      },
      successNote: {
        marginTop: 8,
        fontSize: 11,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      },
      errorNote: {
        marginTop: 8,
        fontSize: 11,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-state-error-primary, #d9480f)',
      },
      warnNote: {
        marginTop: 8,
        fontSize: 11,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-state-warning-primary, #b26a00)',
      },
      priceTable: {
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      },
      priceHeader: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 8,
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      priceHeaderCell: {
        flex: '0 0 92px',
      },
      priceHeaderKey: {
        flex: '1 1 220px',
        minWidth: 160,
      },
      priceRow: {
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
      },
      priceKeyInput: {
        flex: '1 1 220px',
        minWidth: 160,
      },
      priceNumberInput: {
        flex: '0 0 92px',
        width: 92,
      },
      priceActions: {
        flex: '0 0 auto',
      },
      priceCardsNarrow: {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      },
      priceCardNarrow: {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: 10,
        border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.05))',
      },
      priceCardFields: {
        display: 'grid',
        gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
        gap: 8,
        alignItems: 'end',
      },
      priceCardField: {
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 0,
      },
      priceCardLabel: {
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      priceCardDelete: {
        boxSizing: 'border-box',
        width: '100%',
        minHeight: 30,
      },
      note: {
        marginTop: 8,
        fontSize: 11,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      pluginGrid: {
        display: 'grid',
        gap: 10,
      },
      optionRow: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        fontSize: 12,
        color: 'var(--dsw-alias-label-primary, #171717)',
      },
      checkbox: {
        margin: '2px 0 0',
        accentColor: 'var(--dsw-alias-state-business-primary, #4d6bfe)',
      },
      optionText: {
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        minWidth: 0,
      },
      optionLabel: {
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, #171717)',
      },
      optionDescription: {
        fontSize: 11,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
      footer: {
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        flexWrap: 'wrap',
        marginTop: 16,
        paddingTop: 14,
        borderTop: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.22))',
      },
      button: {
        padding: '7px 14px',
        border: '1px solid var(--dsw-alias-state-business-primary, #4d6bfe)',
        borderRadius: 6,
        background: 'var(--dsw-alias-state-business-primary, #4d6bfe)',
        color: '#fff',
        font: 'inherit',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
      },
      buttonDisabled: {
        cursor: 'default',
        opacity: 0.55,
      },
      secondaryButton: {
        padding: '5px 10px',
        border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
        borderRadius: 6,
        background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,.08))',
        color: 'var(--dsw-alias-label-primary, #171717)',
        font: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
      },
      statusOk: {
        fontSize: 12,
        color: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      },
      statusError: {
        fontSize: 12,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-state-error-primary, #d9480f)',
      },
      footerNote: {
        marginLeft: 'auto',
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary, #666)',
      },
    }

    function isObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    function stringValue(value) {
      return typeof value === 'string' ? value : ''
    }

    function usageNumber(value) {
      return Number.isSafeInteger(value) && value >= 0 ? value : 0
    }

    function formatUsageNumber(value) {
      return usageNumber(value).toLocaleString()
    }

    function formatUnits(value) {
      return (typeof value === 'number' && Number.isFinite(value) ? value : 0).toFixed(2)
    }

    function formatBaseAmount(value, decimals) {
      const digits = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 2
      return (typeof value === 'number' && Number.isFinite(value) ? value : 0).toFixed(digits)
    }

    function numberString(value, fallback = '') {
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback
    }

    function normalizeCurrencyCode(value) {
      const text = stringValue(value).trim().toUpperCase()
      return /^[A-Z0-9]{1,8}$/.test(text) ? text : ''
    }

    function currencyDecimals(value) {
      const number = Number(value)
      return Number.isInteger(number) && number >= 0 && number <= 4 ? number : 2
    }

    function defaultCurrencyRow(code) {
      const normalized = normalizeCurrencyCode(code) || 'USD'
      if (normalized === 'USD') return { code: normalized, symbol: '$', decimals: '2' }
      if (normalized === 'CNY') return { code: normalized, symbol: '¥', decimals: '2' }
      return { code: normalized, symbol: normalized.slice(0, 4), decimals: '2' }
    }

    function ensureCurrencyRow(rows, code, symbol = '') {
      const normalized = normalizeCurrencyCode(code)
      if (normalized === '') return null
      const existing = rows.find((row) => normalizeCurrencyCode(row.code) === normalized)
      if (existing !== undefined) return existing
      const row = defaultCurrencyRow(normalized)
      const text = stringValue(symbol).trim()
      if (text.length >= 1 && text.length <= 4) row.symbol = text
      rows.push(row)
      return row
    }

    function currencyRowFor(rows, code) {
      const normalized = normalizeCurrencyCode(code)
      return Array.isArray(rows)
        ? rows.find((row) => normalizeCurrencyCode(row.code) === normalized)
        : undefined
    }

    function blankCurrencies() {
      return DEFAULT_BILLING.currencies.map((currency) => ({ ...currency }))
    }

    function blankBilling() {
      return {
        baseCurrency: DEFAULT_BILLING.baseCurrency,
        currencies: blankCurrencies(),
        providers: DEFAULT_BILLING.providers.map((provider) => ({ ...provider })),
        prices: DEFAULT_BILLING.prices.map((price) => ({ ...price })),
      }
    }

    function billingFromSettings(value) {
      if (!isObject(value)) return blankBilling()
      const legacyCurrencyPerCredit = Number(value.currencyPerCredit)
      const hasLegacyCurrency = Number.isFinite(legacyCurrencyPerCredit) && legacyCurrencyPerCredit > 0
      const legacyBaseCode = typeof value.baseCurrency === 'string'
        ? normalizeCurrencyCode(value.baseCurrency)
        : (isObject(value.baseCurrency) ? normalizeCurrencyCode(value.baseCurrency.code) : '')
      const legacyBaseSymbol = isObject(value.baseCurrency)
        ? stringValue(value.baseCurrency.symbol).trim()
        : ''
      const baseCurrency = legacyBaseCode || 'USD'
      const currencies = []
      if (isObject(value.currencies)) {
        for (const [rawCode, currency] of Object.entries(value.currencies)) {
          const code = normalizeCurrencyCode(rawCode)
          if (code === '' || !isObject(currency)) continue
          const symbol = stringValue(currency.symbol).trim()
          currencies.push({
            code,
            symbol: symbol.length >= 1 && symbol.length <= 4 ? symbol : defaultCurrencyRow(code).symbol,
            decimals: String(currencyDecimals(currency.decimals)),
          })
        }
      }
      if (currencies.length === 0) currencies.push(...blankCurrencies())
      const baseRow = ensureCurrencyRow(currencies, baseCurrency, legacyBaseSymbol)
      if (baseRow !== null && legacyBaseSymbol !== '' && !isObject(value.currencies)) {
        baseRow.symbol = legacyBaseSymbol
      }
      const providers = []
      if (isObject(value.providers)) {
        for (const [id, provider] of Object.entries(value.providers)) {
          if (!isObject(provider)) continue
          const priceCurrency = normalizeCurrencyCode(provider.priceCurrency)
            || (provider.mode === 'cny' ? 'CNY' : (provider.mode === 'usd' ? 'USD' : baseCurrency))
          ensureCurrencyRow(currencies, priceCurrency)
          const defaultUnitName = priceCurrency
          const savedUnitName = stringValue(provider.unitName).trim()
          const defaultUnitToBase = priceCurrency === 'USD' && hasLegacyCurrency
            ? String(legacyCurrencyPerCredit)
            : '1'
          const unitToBase = Number(provider.unitToBase)
          const legacyUnitToBase = Number(provider.unitToCny)
          providers.push({
            id,
            priceCurrency,
            unitName: savedUnitName.length >= 1 && savedUnitName.length <= 20
              ? savedUnitName
              : defaultUnitName,
            unitToBase: Number.isFinite(unitToBase) && unitToBase > 0
              ? String(unitToBase)
              : (Number.isFinite(legacyUnitToBase) && legacyUnitToBase > 0
                ? String(legacyUnitToBase)
                : defaultUnitToBase),
            groupRatio: numberString(provider.groupRatio, '1'),
            pricingUrl: stringValue(provider.pricingUrl),
          })
        }
      }
      const prices = []
      if (isObject(value.prices)) {
        for (const [key, price] of Object.entries(value.prices)) {
          if (!isObject(price)) continue
          prices.push({
            key,
            input: numberString(price.in, ''),
            output: numberString(price.out, ''),
            cacheRead: numberString(price.cacheRead, '0'),
            cacheWrite: numberString(price.cacheWrite, '0'),
          })
        }
      }
      return { baseCurrency, currencies, providers, prices }
    }

    function parsePriceNumber(value) {
      const text = String(value ?? '').trim()
      if (text === '') return null
      const number = Number(text)
      return Number.isFinite(number) && number >= 0 ? number : null
    }

    function parseCachePriceNumber(value) {
      const text = String(value ?? '').trim()
      if (text === '') return 0
      const number = Number(text)
      return Number.isFinite(number) && number >= 0 ? number : null
    }

    function buildBillingPayload(value) {
      const baseCurrency = normalizeCurrencyCode(value?.baseCurrency)
      if (baseCurrency === '') {
        throw new Error('计费口径：请选择基准货币')
      }
      const currencyRows = Array.isArray(value?.currencies) ? value.currencies : []
      if (currencyRows.length === 0) {
        throw new Error('计费口径：至少需要一个币种')
      }
      const currencies = {}
      currencyRows.forEach((row, index) => {
        const line = index + 1
        const code = normalizeCurrencyCode(row?.code)
        if (code === '') throw new Error(`币种第 ${line} 行：代码必须是 1~8 位字母数字`)
        if (Object.hasOwn(currencies, code)) {
          throw new Error(`币种第 ${line} 行：代码「${code}」重复`)
        }
        const symbol = stringValue(row?.symbol).trim()
        if (symbol.length < 1 || symbol.length > 4) {
          throw new Error(`币种第 ${line} 行：符号必须是 1~4 字符的非空字符串`)
        }
        const decimalsText = String(row?.decimals ?? '').trim()
        const decimals = Number(decimalsText)
        if (decimalsText === '' || !Number.isInteger(decimals) || decimals < 0 || decimals > 4) {
          throw new Error(`币种第 ${line} 行：小数位必须是 0~4 的整数`)
        }
        currencies[code] = { symbol, decimals }
      })
      if (!Object.hasOwn(currencies, baseCurrency)) {
        throw new Error('计费口径：基准货币必须存在于币种表中')
      }
      const providerRows = Array.isArray(value?.providers) ? value.providers : []
      const providers = {}
      providerRows.forEach((row, index) => {
        const line = index + 1
        const providerId = stringValue(row?.id).trim()
        if (providerId === '') throw new Error(`供应商第 ${line} 行：供应商 id 不能为空`)
        if (providerId.includes('/')) {
          throw new Error(`供应商第 ${line} 行：供应商 id 不能包含 /`)
        }
        if (Object.hasOwn(providers, providerId)) {
          throw new Error(`供应商第 ${line} 行：供应商 id「${providerId}」重复`)
        }
        const priceCurrency = normalizeCurrencyCode(row?.priceCurrency)
        if (priceCurrency === '' || !Object.hasOwn(currencies, priceCurrency)) {
          throw new Error(`供应商第 ${line} 行：标价币种必须在币种表中定义`)
        }
        const unitName = stringValue(row?.unitName).trim()
        if (unitName.length < 1 || unitName.length > 20) {
          throw new Error(`供应商第 ${line} 行：单位名称必须是 1~20 字符的非空字符串`)
        }
        const unitToBaseText = String(row?.unitToBase ?? '').trim()
        const unitToBase = Number(unitToBaseText)
        if (unitToBaseText === '' || !Number.isFinite(unitToBase) || unitToBase <= 0) {
          throw new Error(`供应商第 ${line} 行：1 单位折基准货币必须是大于 0 的数字`)
        }
        const groupRatioText = String(row?.groupRatio ?? '').trim()
        const groupRatio = Number(groupRatioText)
        if (groupRatioText === '' || !Number.isFinite(groupRatio) || groupRatio <= 0) {
          throw new Error(`供应商第 ${line} 行：分组倍率必须是大于 0 的数字`)
        }
        const pricingUrl = stringValue(row?.pricingUrl).trim()
        if (pricingUrl !== '') {
          let parsedUrl
          try {
            parsedUrl = new URL(pricingUrl)
          } catch {
            parsedUrl = undefined
          }
          if (
            parsedUrl === undefined
            || (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:')
          ) {
            throw new Error(`供应商第 ${line} 行：价格页地址必须是 http(s) 地址或留空`)
          }
        }
        providers[providerId] = { priceCurrency, groupRatio, unitName, unitToBase, pricingUrl }
      })
      const rows = Array.isArray(value?.prices) ? value.prices : []
      const prices = {}
      rows.forEach((row, index) => {
        const line = index + 1
        const key = stringValue(row?.key).trim()
        const separator = key.indexOf('/')
        if (key === '') throw new Error(`价格第 ${line} 行：模型键不能为空`)
        if (separator <= 0 || separator >= key.length - 1) {
          throw new Error(`价格第 ${line} 行：模型键必须形如 provider/model`)
        }
        if (Object.hasOwn(prices, key)) {
          throw new Error(`价格第 ${line} 行：模型键「${key}」重复`)
        }
        const input = parsePriceNumber(row?.input)
        const output = parsePriceNumber(row?.output)
        const cacheRead = parseCachePriceNumber(row?.cacheRead)
        const cacheWrite = parseCachePriceNumber(row?.cacheWrite)
        if (input === null) throw new Error(`价格第 ${line} 行：输入单价必须是 >= 0 的数字`)
        if (output === null) throw new Error(`价格第 ${line} 行：输出单价必须是 >= 0 的数字`)
        if (cacheRead === null) throw new Error(`价格第 ${line} 行：缓存读单价必须是 >= 0 的数字`)
        if (cacheWrite === null) throw new Error(`价格第 ${line} 行：缓存写单价必须是 >= 0 的数字`)
        prices[key] = { in: input, out: output, cacheRead, cacheWrite }
      })
      return { baseCurrency, currencies, providers, prices }
    }

    function roleProviderIds(roles) {
      const providerIds = []
      const seen = new Set()
      for (const role of ROLES) {
        const provider = stringValue(roles?.[role.key]?.provider).trim()
        if (provider === '' || seen.has(provider)) continue
        seen.add(provider)
        providerIds.push(provider)
      }
      return providerIds
    }

    function roleModelKeys(roles) {
      const modelKeys = []
      const seen = new Set()
      for (const role of ROLES) {
        const value = roles?.[role.key]
        const provider = stringValue(value?.provider).trim()
        const model = stringValue(value?.model).trim()
        if (provider === '' || model === '') continue
        const key = `${provider}/${model}`
        if (seen.has(key)) continue
        seen.add(key)
        modelKeys.push(key)
      }
      return modelKeys
    }

    function defaultProviderConfig(providerId, priceCurrency = 'USD') {
      const currency = normalizeCurrencyCode(priceCurrency) || 'USD'
      return {
        id: providerId,
        priceCurrency: currency,
        unitName: currency,
        unitToBase: '1',
        groupRatio: '1',
        pricingUrl: '',
      }
    }

    function providerConfigFor(billingValue, providerId) {
      const saved = Array.isArray(billingValue?.providers)
        ? billingValue.providers.find((row) => stringValue(row?.id).trim() === providerId)
        : undefined
      return saved === undefined
        ? defaultProviderConfig(providerId, billingValue?.baseCurrency || 'USD')
        : {
            ...defaultProviderConfig(providerId, saved.priceCurrency || billingValue?.baseCurrency || 'USD'),
            ...saved,
            id: providerId,
          }
    }

    function defaultPriceRow(modelKey) {
      return { key: modelKey, input: '0', output: '0', cacheRead: '0', cacheWrite: '0' }
    }

    function priceConfigFor(billingValue, modelKey) {
      const saved = Array.isArray(billingValue?.prices)
        ? billingValue.prices.find((row) => stringValue(row?.key).trim() === modelKey)
        : undefined
      return saved === undefined
        ? defaultPriceRow(modelKey)
        : { ...defaultPriceRow(modelKey), ...saved, key: modelKey }
    }

    function billingForRoles(billingValue, roles) {
      return {
        baseCurrency: stringValue(billingValue?.baseCurrency).trim(),
        currencies: Array.isArray(billingValue?.currencies)
          ? billingValue.currencies.map((currency) => ({ ...currency }))
          : blankCurrencies(),
        providers: roleProviderIds(roles).map((providerId) => ({
          ...providerConfigFor(billingValue, providerId),
        })),
        prices: roleModelKeys(roles).map((modelKey) => ({
          ...priceConfigFor(billingValue, modelKey),
        })),
      }
    }

    function useNarrowPriceLayout() {
      const query = '(max-width: 719px)'
      const readNarrow = () => {
        if (typeof window === 'undefined') return false
        if (typeof window.matchMedia === 'function') {
          return window.matchMedia(query).matches
        }
        return typeof window.innerWidth === 'number' ? window.innerWidth < 720 : false
      }
      const [narrow, setNarrow] = React.useState(readNarrow)

      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
        if (typeof window.matchMedia === 'function') {
          const media = window.matchMedia(query)
          const onChange = (event) => setNarrow(event.matches)
          setNarrow(media.matches)
          if (typeof media.addEventListener === 'function') {
            media.addEventListener('change', onChange)
            return () => media.removeEventListener('change', onChange)
          }
          if (typeof media.addListener === 'function') {
            media.addListener(onChange)
            return () => media.removeListener(onChange)
          }
          return undefined
        }
        const onResize = () => {
          setNarrow(typeof window.innerWidth === 'number' && window.innerWidth < 720)
        }
        if (typeof window.addEventListener !== 'function') return undefined
        window.addEventListener('resize', onResize)
        onResize()
        return () => {
          if (typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', onResize)
          }
        }
      }, [])

      return narrow
    }

    function readToken() {
      const meta = document.querySelector(`meta[name="${TOKEN_META}"]`)
      return meta?.getAttribute('content') ?? ''
    }

    async function requestUrl(url, method, body, signal) {
      const token = readToken()
      if (token === '') throw new Error('设置令牌无效，请刷新页面后重试')
      const headers = { [TOKEN_HEADER]: token }
      if (body !== undefined) headers['content-type'] = 'application/json'
      const response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
        cache: 'no-store',
        credentials: 'same-origin',
      })
      let data
      try {
        data = await response.json()
      } catch {
        data = undefined
      }
      if (!response.ok) {
        throw new Error(data?.error || `请求失败（${response.status}）`)
      }
      return isObject(data) ? data : {}
    }

    function request(method, body, signal) {
      return requestUrl(SETTINGS_URL, method, body, signal)
    }

    function blankRoles() {
      const roles = {}
      for (const role of ROLES) {
        roles[role.key] = {
          provider: '',
          model: '',
          reasoningEffort: '',
          maxTokens: '',
        }
      }
      return roles
    }

    function rolesFromSettings(value) {
      const roles = blankRoles()
      const settings = isObject(value) ? value : {}
      for (const role of ROLES) {
        const source = isObject(settings[role.key]) ? settings[role.key] : {}
        const savedMaxTokens = Number.isSafeInteger(source.maxTokens) && source.maxTokens > 0
          ? String(source.maxTokens)
          : ''
        roles[role.key] = {
          provider: stringValue(source.provider),
          model: stringValue(source.model),
          reasoningEffort: stringValue(source.reasoningEffort),
          maxTokens: savedMaxTokens,
        }
      }
      return roles
    }

    function providersOf(options) {
      return Array.isArray(options?.providers)
        ? options.providers.filter((provider) => isObject(provider) && typeof provider.id === 'string')
        : []
    }

    function modelsOf(providers, providerId) {
      const provider = providers.find((item) => item.id === providerId)
      return provider !== undefined && Array.isArray(provider.models)
        ? provider.models.filter((model) => isObject(model) && typeof model.id === 'string')
        : []
    }

    function effortsOf(providers, providerId, modelId) {
      const model = modelsOf(providers, providerId).find((item) => item.id === modelId)
      return model !== undefined && Array.isArray(model.efforts)
        ? model.efforts.filter((effort) => typeof effort === 'string' && effort !== '')
        : []
    }

    function entityChoices(items, current) {
      const choices = [{ value: '', label: '未设置' }]
      for (const item of items) {
        choices.push({ value: item.id, label: item.name || item.id })
      }
      if (current !== '' && !items.some((item) => item.id === current)) {
        choices.push({ value: current, label: `${current}（当前值）` })
      }
      return choices
    }

    function effortChoices(items, current) {
      const choices = [{ value: '', label: '未设置' }]
      for (const effort of items) choices.push({ value: effort, label: effort })
      if (current !== '' && !items.includes(current)) {
        choices.push({ value: current, label: `${current}（当前值）` })
      }
      return choices
    }

    function renderSelect(value, choices, onChange, disabled, label) {
      return h(
        'select',
        {
          value,
          onChange,
          disabled,
          'aria-label': label,
          style: { ...styles.control, ...(disabled ? styles.disabledControl : {}) },
        },
        choices.map((choice, index) => h(
          'option',
          { key: choice.value === '' ? `__empty-${index}` : choice.value, value: choice.value },
          choice.label,
        )),
      )
    }

    function renderField(label, control) {
      return h(
        'label',
        { style: styles.field },
        h('span', { style: styles.fieldLabel }, label),
        control,
      )
    }

    function buildPayload(roles, routerEnabled, autoVerifyEnabled, autoVerifyMaxRetriesValue, dailyLimitValue, billingValue) {
      const payload = {}
      for (const role of ROLES) {
        const value = roles[role.key]
        const provider = value.provider.trim()
        const model = value.model.trim()
        if (provider === '' && model === '') continue
        if (provider === '' || model === '') {
          throw new Error(`${role.label}：请同时选择模型提供方和模型`)
        }

        const entry = { provider, model }
        const effort = value.reasoningEffort.trim()
        if (effort !== '') entry.reasoningEffort = effort

        if (value.maxTokens.trim() !== '') {
          const maxTokens = Number(value.maxTokens)
          if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
            throw new Error(`${role.label}：最大输出 tokens 必须是正整数`)
          }
          entry.maxTokens = maxTokens
        }
        payload[role.key] = entry
      }
      payload.router = { enabled: routerEnabled === true }
      const maxRetries = Number(String(autoVerifyMaxRetriesValue).trim())
      if (!Number.isSafeInteger(maxRetries) || maxRetries < 1 || maxRetries > 5) {
        throw new Error('自动核实最多返工次数必须是 1~5 的整数')
      }
      payload.autoVerify = {
        enabled: autoVerifyEnabled === true,
        maxRetries,
      }
      const dailyLimit = Number(String(dailyLimitValue).trim())
      if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 200) {
        throw new Error('每日角色调用上限必须是 1~200 的整数')
      }
      payload.dailyLimit = dailyLimit
      payload.billing = buildBillingPayload(billingValue)
      return payload
    }

    function ModelRolesSettings({ view }) {
      const [roles, setRoles] = React.useState(blankRoles)
      const [options, setOptions] = React.useState({ providers: [] })
      const [loading, setLoading] = React.useState(true)
      const [loadError, setLoadError] = React.useState('')
      const [saving, setSaving] = React.useState(false)
      const [saveState, setSaveState] = React.useState(null)
      const [reloadKey, setReloadKey] = React.useState(0)
      const [routerEnabled, setRouterEnabled] = React.useState(false)
      const [autoVerifyEnabled, setAutoVerifyEnabled] = React.useState(false)
      const [autoVerifyMaxRetries, setAutoVerifyMaxRetries] = React.useState('2')
      const [dailyLimit, setDailyLimit] = React.useState('25')
      const [usage, setUsage] = React.useState(null)
      const [billing, setBilling] = React.useState(blankBilling)
      const [fetchingProvider, setFetchingProvider] = React.useState('')
      const [fetchingAction, setFetchingAction] = React.useState('')
      const [fetchState, setFetchState] = React.useState(null)
      const narrowPriceLayout = useNarrowPriceLayout()

      React.useEffect(() => {
        const controller = new AbortController()
        let alive = true
        setLoading(true)
        setLoadError('')
        setSaveState(null)
        setFetchState(null)
        request('GET', undefined, controller.signal)
          .then((data) => {
            if (!alive) return
            setOptions({ providers: providersOf(data.options) })
            setRoles(rolesFromSettings(data.settings))
            setRouterEnabled(data.settings?.router?.enabled === true)
            setAutoVerifyEnabled(data.settings?.autoVerify?.enabled === true)
            setAutoVerifyMaxRetries(
              String(
                Number.isSafeInteger(data.settings?.autoVerify?.maxRetries)
                  ? data.settings.autoVerify.maxRetries
                  : 2,
              ),
            )
            setDailyLimit(
              String(
                Number.isSafeInteger(data.settings?.dailyLimit)
                  ? data.settings.dailyLimit
                  : 25,
              ),
            )
            setBilling(billingFromSettings(data.settings?.billing))
            setUsage(isObject(data.usage) ? data.usage : null)
          })
          .catch((error) => {
            if (!alive || error?.name === 'AbortError') return
            setLoadError(error instanceof Error ? error.message : '读取模型设置失败')
          })
          .finally(() => {
            if (alive) setLoading(false)
          })
        return () => {
          alive = false
          controller.abort()
        }
      }, [reloadKey])

      const patchRole = (roleKey, patch) => {
        setRoles((current) => ({
          ...current,
          [roleKey]: { ...current[roleKey], ...patch },
        }))
        setSaveState(null)
      }

      const patchProvider = (providerId, patch) => {
        setBilling((current) => {
          const index = current.providers.findIndex((row) => row.id === providerId)
          const base = index >= 0
            ? current.providers[index]
            : defaultProviderConfig(providerId, current.baseCurrency)
          const nextRow = { ...base, ...patch, id: providerId }
          return {
            ...current,
            providers: index >= 0
              ? current.providers.map((row, rowIndex) => (rowIndex === index ? nextRow : row))
              : [...current.providers, nextRow],
          }
        })
        setSaveState(null)
        setFetchState(null)
      }

      const patchPrice = (modelKey, patch) => {
        setBilling((current) => {
          const index = current.prices.findIndex((row) => row.key === modelKey)
          const base = index >= 0 ? current.prices[index] : defaultPriceRow(modelKey)
          const nextRow = { ...base, ...patch, key: modelKey }
          return {
            ...current,
            prices: index >= 0
              ? current.prices.map((row, rowIndex) => (rowIndex === index ? nextRow : row))
              : [...current.prices, nextRow],
          }
        })
        setSaveState(null)
      }

      const patchBaseCurrency = (code) => {
        setBilling((current) => ({ ...current, baseCurrency: normalizeCurrencyCode(code) }))
        setSaveState(null)
      }

      const addCurrency = () => {
        setBilling((current) => ({
          ...current,
          currencies: [...current.currencies, { code: '', symbol: '', decimals: '2' }],
        }))
        setSaveState(null)
      }

      const patchCurrency = (index, patch) => {
        setBilling((current) => {
          const source = current.currencies[index]
          if (source === undefined) return current
          const oldCode = normalizeCurrencyCode(source.code)
          const rawNextCode = Object.hasOwn(patch, 'code')
            ? stringValue(patch.code).trim().toUpperCase()
            : source.code
          const nextCode = normalizeCurrencyCode(rawNextCode)
          const nextRow = { ...source, ...patch, code: rawNextCode }
          const currencies = current.currencies.map((row, rowIndex) => (
            rowIndex === index ? nextRow : row
          ))
          let baseCurrency = current.baseCurrency
          let providers = current.providers
          if (oldCode !== '' && nextCode !== '' && oldCode !== nextCode) {
            if (baseCurrency === oldCode) baseCurrency = nextCode
            providers = providers.map((provider) => (
              provider.priceCurrency === oldCode
                ? { ...provider, priceCurrency: nextCode }
                : provider
            ))
          }
          return {
            ...current,
            baseCurrency,
            currencies,
            providers,
          }
        })
        setSaveState(null)
      }

      const removeCurrency = (index) => {
        const row = billing.currencies[index]
        if (row === undefined) return
        const code = normalizeCurrencyCode(row.code)
        if (code !== '' && billing.baseCurrency === code) {
          setSaveState({ kind: 'error', message: `币种 ${code} 是基准货币，不能删除` })
          return
        }
        const usedByProvider = billing.providers.some((provider) => provider.priceCurrency === code)
        if (code !== '' && usedByProvider) {
          setSaveState({ kind: 'error', message: `币种 ${code} 正被供应商使用，不能删除` })
          return
        }
        setBilling((current) => ({
          ...current,
          currencies: current.currencies.filter((_currency, rowIndex) => rowIndex !== index),
        }))
        setSaveState(null)
      }

      const mergeProviderPrices = (providerId, fetchedPrices) => {
        const activeModelKeys = new Set(roleModelKeys(roles))
        const entries = Object.entries(fetchedPrices)
          .filter(([, price]) => isObject(price))
          .map(([modelName, price]) => ({
            key: `${providerId}/${modelName}`,
            price,
          }))
          .filter(({ key }) => activeModelKeys.has(key))
        setBilling((current) => {
          const prices = current.prices.map((priceRow) => ({ ...priceRow }))
          for (const { key, price } of entries) {
            const nextRow = {
              key,
              input: numberString(price.in, '0'),
              output: numberString(price.out, '0'),
              cacheRead: numberString(price.cacheRead, '0'),
              cacheWrite: numberString(price.cacheWrite, '0'),
            }
            const existingIndex = prices.findIndex((priceRow) => priceRow.key === key)
            if (existingIndex >= 0) {
              prices[existingIndex] = { ...prices[existingIndex], ...nextRow }
            } else {
              prices.push(nextRow)
            }
          }
          return { ...current, prices }
        })
        return entries.length
      }

      const runPricingLookup = async (providerId, action) => {
        const row = providerConfigFor(billing, providerId)
        const pricingUrl = stringValue(row?.pricingUrl).trim()
        if (pricingUrl === '') {
          setFetchState({ kind: 'error', message: '请先填写价格页地址' })
          return
        }
        setFetchingProvider(providerId)
        setFetchingAction(action)
        setFetchState(null)
        try {
          const data = action === 'ai'
            ? await requestUrl(PRICING_AI_URL, 'POST', { provider: providerId, url: pricingUrl })
            : await requestUrl(
              `${PRICING_FETCH_URL}?provider=${encodeURIComponent(providerId)}&url=${encodeURIComponent(pricingUrl)}`,
              'GET',
            )
          const fetchedPrices = isObject(data.prices) ? data.prices : {}
          const mergedCount = mergeProviderPrices(providerId, fetchedPrices)
          const status = data.status === 'empty' ? 'empty' : 'ok'
          const addressNote = data.urlSaved === false
            ? `本次使用地址与已保存地址不同：本次 ${stringValue(data.url).trim() || '未填写'}，已保存 ${stringValue(data.savedUrl).trim() || '未保存'}`
            : ''
          if (status === 'empty') {
            const suggestedUrl = stringValue(data.suggestedUrl).trim()
            const parts = [stringValue(data.message).trim() || '没有从页面解析到价格']
            if (suggestedUrl !== '') parts.push(`试试：${suggestedUrl}`)
            if (addressNote !== '') parts.push(addressNote)
            setFetchState({
              kind: 'empty',
              message: parts.join('；'),
              provider: providerId,
              suggestedUrl,
            })
            return
          }
          const parts = []
          const responseMessage = stringValue(data.message).trim()
          if (responseMessage !== '') parts.push(responseMessage)
          parts.push(action === 'ai'
            ? `AI 查出 ${mergedCount} 个模型价格，记得保存`
            : (mergedCount === 0
              ? '该供应商当前没有可用模型（角色里没配），请先在上方角色配置里选择模型'
              : `已更新 ${mergedCount} 个模型价格`))
          const perCall = Number.isSafeInteger(data.stats?.perCall) && data.stats.perCall > 0
            ? data.stats.perCall
            : 0
          const unpriced = Number.isSafeInteger(data.stats?.unpriced) && data.stats.unpriced > 0
            ? data.stats.unpriced
            : 0
          if (perCall > 0 || unpriced > 0) {
            parts.push(`另有 ${perCall} 个按次计价、${unpriced} 个没有按 token 单价`)
          }
          if (addressNote !== '') parts.push(addressNote)
          setFetchState({ kind: 'ok', message: parts.join('；') })
        } catch (error) {
          setFetchState({
            kind: 'error',
            message: error instanceof Error ? error.message : '获取价格失败',
          })
        } finally {
          setFetchingProvider('')
          setFetchingAction('')
        }
      }

      const fetchProviderPrices = (providerId) => runPricingLookup(providerId, 'fetch')
      const aiLookupProviderPrices = (providerId) => runPricingLookup(providerId, 'ai')

      const save = async () => {
        if (saving) return
        setSaveState(null)
        let payload
        try {
          payload = buildPayload(
            roles,
            routerEnabled,
            autoVerifyEnabled,
            autoVerifyMaxRetries,
            dailyLimit,
            billingForRoles(billing, roles),
          )
        } catch (error) {
          setSaveState({ kind: 'error', message: error instanceof Error ? error.message : '设置格式不正确' })
          return
        }

        setSaving(true)
        try {
          await request('POST', payload)
          try {
            const refreshed = await request('GET')
            setUsage(isObject(refreshed.usage) ? refreshed.usage : null)
          } catch {
            // The save succeeded; a failed usage refresh must not turn it into an error.
          }
          setSaveState({ kind: 'ok', message: '已保存' })
        } catch (error) {
          setSaveState({ kind: 'error', message: error instanceof Error ? error.message : '保存失败' })
        } finally {
          setSaving(false)
        }
      }

      if (view !== 'page') return null

      const controlsDisabled = loading || saving || loadError !== '' || fetchingProvider !== ''
      const providers = providersOf(options)
      const baseCode = normalizeCurrencyCode(billing.baseCurrency) || 'USD'
      const baseCurrencyRow = currencyRowFor(billing.currencies, baseCode) || defaultCurrencyRow(baseCode)
      const baseSymbol = stringValue(baseCurrencyRow.symbol).trim() || '$'
      const baseDecimals = currencyDecimals(baseCurrencyRow.decimals)
      const currencyChoices = billing.currencies
        .map((currency) => ({ row: currency, code: normalizeCurrencyCode(currency.code) }))
        .filter(({ code }) => code !== '')
        .map(({ row, code }) => ({ value: code, label: `${code} ${stringValue(row.symbol).trim()}`.trim() }))
      if (!currencyChoices.some((choice) => choice.value === baseCode)) {
        currencyChoices.push({ value: baseCode, label: `${baseCode} ${baseSymbol}` })
      }
      const activeProviderIds = roleProviderIds(roles)
      const activeModelKeys = roleModelKeys(roles)
      const controlStyle = (extra) => ({
        ...styles.control,
        ...extra,
        ...(controlsDisabled ? styles.disabledControl : {}),
      })

      const roleCards = ROLES.map((role) => {
        const value = roles[role.key]
        const providerChoices = entityChoices(providers, value.provider)
        const models = modelsOf(providers, value.provider)
        const modelChoices = entityChoices(models, value.model)
        const efforts = effortsOf(providers, value.provider, value.model)
        const effortOptions = effortChoices(efforts, value.reasoningEffort)
        const currentModel = value.provider !== '' && value.model !== ''
          ? `${value.provider} / ${value.model}`
          : '未配置'

        return h(
          'div',
          { key: role.key, style: styles.roleCard },
          h(
            'div',
            { style: styles.roleHead },
            h(
              'div',
              { style: { minWidth: 0 } },
              h(
                'div',
                { style: styles.roleTitleRow },
                h('span', { style: styles.roleLabel }, role.label),
                h('span', { style: styles.roleDescription }, role.description),
              ),
            ),
            h('span', { style: styles.currentModel }, currentModel),
          ),
          h(
            'div',
            { style: styles.fields },
            renderField('模型提供方', renderSelect(
              value.provider,
              providerChoices,
              (event) => patchRole(role.key, {
                provider: event.target.value,
                model: '',
                reasoningEffort: '',
              }),
              controlsDisabled,
              `${role.label}的模型提供方`,
            )),
            renderField('模型', renderSelect(
              value.model,
              modelChoices,
              (event) => patchRole(role.key, {
                model: event.target.value,
                reasoningEffort: '',
              }),
              controlsDisabled || value.provider === '',
              `${role.label}的模型`,
            )),
            renderField('推理档', renderSelect(
              value.reasoningEffort,
              effortOptions,
              (event) => patchRole(role.key, { reasoningEffort: event.target.value }),
              controlsDisabled || value.model === '' || efforts.length === 0,
              `${role.label}的推理档`,
            )),
            renderField('最大输出 tokens', h('input', {
              type: 'number',
              min: 1,
              step: 1,
              value: value.maxTokens,
              placeholder: MAX_TOKEN_PLACEHOLDERS[role.key],
              disabled: controlsDisabled,
              'aria-label': `${role.label}的最大输出 tokens`,
              onChange: (event) => patchRole(role.key, { maxTokens: event.target.value }),
              style: controlStyle(),
            })),
          ),
          h(
            'div',
            { style: styles.guidance },
            h(
              'div',
              { style: styles.guidanceLine },
              h('span', { style: styles.guidanceLabel }, '定位：'),
              role.positioning,
            ),
            h(
              'div',
              { style: styles.guidanceLine },
              h('span', { style: styles.guidanceLabel }, '适合：'),
              role.suitable,
            ),
            h(
              'div',
              { style: styles.guidanceLine },
              h('span', { style: styles.guidanceLabel }, '避免：'),
              role.avoid,
            ),
            h(
              'div',
              { style: styles.guidanceLine },
              h('span', { style: styles.guidanceLabel }, '选择建议：'),
              role.selectionHint,
            ),
          ),
        )
      })

      const usageToday = isObject(usage?.today) ? usage.today : {}
      const usageMonth = isObject(usage?.month) ? usage.month : {}
      const todayRole = isObject(usageToday.role) ? usageToday.role : {}
      const monthRole = isObject(usageMonth.role) ? usageMonth.role : {}
      const monthRouter = isObject(usageMonth.router) ? usageMonth.router : {}
      const monthChat = isObject(usageMonth.chat) ? usageMonth.chat : {}
      const monthTotals = isObject(usageMonth.totals) ? usageMonth.totals : {}
      const monthCacheRead = usageNumber(monthTotals.cr)
      const monthCacheWrite = usageNumber(monthTotals.cw)
      const monthFinal = isObject(usageMonth.final) ? usageMonth.final : {}
      const usageEstimate = isObject(usage?.estimate) ? usage.estimate : {}
      const monthEstimate = isObject(usageEstimate.month) ? usageEstimate.month : {}
      const monthUnpricedCalls = usageNumber(monthEstimate.unpricedCalls)
      const estimateBase = typeof monthEstimate.base === 'number'
        && Number.isFinite(monthEstimate.base)
        ? monthEstimate.base
        : 0
      const monthByProvider = isObject(monthEstimate.byProvider) ? monthEstimate.byProvider : {}
      const providerEstimateDetail = Object.entries(monthByProvider)
        .filter(([, value]) => isObject(value))
        .map(([providerId, value]) => (
          `${providerId} ${formatUnits(value.units)} ${stringValue(value.unitName) || '单位'} ≈ ${baseSymbol}${formatBaseAmount(value.amount, baseDecimals)}`
        ))
        .join(' · ')
      const usageDailyLimit = Number.isSafeInteger(usage?.dailyLimit)
        ? usage.dailyLimit
        : Number(dailyLimit)
      const dailyLimitNumber = usageNumber(usageDailyLimit)
      const todayCalls = usageNumber(todayRole.calls)
      const overLimit = dailyLimitNumber > 0 && todayCalls > dailyLimitNumber
      const progressPercent = dailyLimitNumber > 0
        ? Math.min(100, (todayCalls / dailyLimitNumber) * 100)
        : 0

      const metric = (key, label, value, sub) => h(
        'div',
        { key, style: styles.metricCard },
        h('div', { style: styles.metricLabel }, label),
        h('div', { style: styles.metricValue }, value),
        sub === undefined ? null : h('div', { style: styles.metricSub }, sub),
      )

      const providerField = (label, control, flex) => h(
        'div',
        { style: { ...styles.field, flex } },
        h('span', { style: styles.fieldLabel }, label),
        control,
      )

      const billingCurrencies = billing.currencies.map((currency, index) => h(
        'div',
        { key: `currency-${index}`, style: styles.currencyRow },
        h('input', {
          type: 'text',
          value: currency.code,
          maxLength: 8,
          placeholder: 'USD',
          disabled: controlsDisabled,
          'aria-label': `币种第 ${index + 1} 行代码`,
          onChange: (event) => patchCurrency(index, { code: event.target.value }),
          style: controlStyle(styles.currencyCodeInput),
        }),
        h('input', {
          type: 'text',
          value: currency.symbol,
          maxLength: 4,
          placeholder: '$',
          disabled: controlsDisabled,
          'aria-label': `币种第 ${index + 1} 行符号`,
          onChange: (event) => patchCurrency(index, { symbol: event.target.value }),
          style: controlStyle(styles.currencySymbolInput),
        }),
        h('input', {
          type: 'number',
          min: 0,
          max: 4,
          step: 1,
          value: currency.decimals,
          disabled: controlsDisabled,
          'aria-label': `币种第 ${index + 1} 行小数位`,
          onChange: (event) => patchCurrency(index, { decimals: event.target.value }),
          style: controlStyle(styles.currencyDecimalsInput),
        }),
        h('button', {
          type: 'button',
          disabled: controlsDisabled,
          onClick: () => removeCurrency(index),
          style: {
            ...styles.secondaryButton,
            ...(controlsDisabled ? styles.disabledControl : {}),
          },
        }, '删除'),
      ))

      const billingProviders = activeProviderIds.map((providerId, index) => {
        const row = providerConfigFor(billing, providerId)
        const fetchingThis = fetchingProvider === providerId
        const priceCurrency = normalizeCurrencyCode(row.priceCurrency) || baseCode
        const providerCurrencyChoices = currencyChoices.some(
          (choice) => choice.value === priceCurrency,
        )
          ? currencyChoices
          : [...currencyChoices, { value: priceCurrency, label: priceCurrency }]
        return h(
          'div',
          { key: `provider-${providerId}`, style: styles.providerRow },
          providerField('供应商 id', h('input', {
            type: 'text',
            value: providerId,
            readOnly: true,
            disabled: controlsDisabled,
            'aria-label': `供应商第 ${index + 1} 行 id`,
            style: controlStyle(),
          }), '1 1 160px'),
          providerField('标价币种', h('select', {
            value: priceCurrency,
            disabled: controlsDisabled,
            'aria-label': `供应商第 ${index + 1} 行标价币种`,
            onChange: (event) => patchProvider(providerId, { priceCurrency: event.target.value }),
            style: controlStyle(),
          },
          providerCurrencyChoices.map((choice) => h(
            'option',
            { key: choice.value, value: choice.value },
            choice.label,
          ))), '0 1 150px'),
          providerField('单位名称', h('input', {
            type: 'text',
            value: row.unitName,
            placeholder: 'USD / CNY',
            disabled: controlsDisabled,
            'aria-label': `供应商第 ${index + 1} 行单位名称`,
            onChange: (event) => patchProvider(providerId, { unitName: event.target.value }),
            style: controlStyle(),
          }), '0 1 120px'),
          providerField(`1 单位 = ${baseSymbol}`, h('input', {
            type: 'number',
            min: 0,
            step: 'any',
            value: row.unitToBase,
            placeholder: '1',
            disabled: controlsDisabled,
            'aria-label': `供应商第 ${index + 1} 行单位折基准货币价`,
            onChange: (event) => patchProvider(providerId, { unitToBase: event.target.value }),
            style: controlStyle(),
          }), '0 1 120px'),
          providerField('分组倍率', h('input', {
            type: 'number',
            min: 0,
            step: 'any',
            value: row.groupRatio,
            placeholder: '1',
            disabled: controlsDisabled,
            'aria-label': `供应商第 ${index + 1} 行分组倍率`,
            onChange: (event) => patchProvider(providerId, { groupRatio: event.target.value }),
            style: controlStyle(),
          }), '0 1 120px'),
          providerField('价格页地址', h('input', {
            type: 'text',
            value: row.pricingUrl,
            placeholder: 'https://…/api/pricing（可留空）',
            disabled: controlsDisabled,
            'aria-label': `供应商第 ${index + 1} 行价格页地址`,
            onChange: (event) => patchProvider(providerId, { pricingUrl: event.target.value }),
            style: controlStyle(),
          }), '2 1 260px'),
          h(
            'div',
            { style: { ...styles.providerActions, marginLeft: 'auto' } },
            h('button', {
              type: 'button',
              disabled: controlsDisabled,
              onClick: () => fetchProviderPrices(providerId),
              style: {
                ...styles.secondaryButton,
                ...(controlsDisabled ? styles.disabledControl : {}),
              },
            }, fetchingThis && fetchingAction === 'fetch' ? '获取中…' : '获取价格'),
            h('button', {
              type: 'button',
              disabled: controlsDisabled,
              onClick: () => aiLookupProviderPrices(providerId),
              style: {
                ...styles.secondaryButton,
                ...(controlsDisabled ? styles.disabledControl : {}),
              },
            }, fetchingThis && fetchingAction === 'ai' ? 'AI 查价中…' : 'AI 查价'),
          ),
        )
      })

      const billingRows = activeModelKeys.map((modelKey, index) => {
        const row = priceConfigFor(billing, modelKey)
        return h(
        'div',
        { key: `price-${modelKey}`, style: styles.priceRow },
        h('input', {
          type: 'text',
          value: modelKey,
          readOnly: true,
          disabled: controlsDisabled,
          'aria-label': `价格第 ${index + 1} 行模型键`,
          style: controlStyle(styles.priceKeyInput),
        }),
        h('input', {
          type: 'number',
          min: 0,
          step: 'any',
          value: row.input,
          placeholder: '输入 /M',
          disabled: controlsDisabled,
          'aria-label': `价格第 ${index + 1} 行输入单价`,
          onChange: (event) => patchPrice(modelKey, { input: event.target.value }),
          style: controlStyle(styles.priceNumberInput),
        }),
        h('input', {
          type: 'number',
          min: 0,
          step: 'any',
          value: row.output,
          placeholder: '输出 /M',
          disabled: controlsDisabled,
          'aria-label': `价格第 ${index + 1} 行输出单价`,
          onChange: (event) => patchPrice(modelKey, { output: event.target.value }),
          style: controlStyle(styles.priceNumberInput),
        }),
        h('input', {
          type: 'number',
          min: 0,
          step: 'any',
          value: row.cacheRead,
          placeholder: '缓存读 /M',
          disabled: controlsDisabled,
          'aria-label': `价格第 ${index + 1} 行缓存读单价`,
          onChange: (event) => patchPrice(modelKey, { cacheRead: event.target.value }),
          style: controlStyle(styles.priceNumberInput),
        }),
        h('input', {
          type: 'number',
          min: 0,
          step: 'any',
          value: row.cacheWrite,
          placeholder: '缓存写 /M',
          disabled: controlsDisabled,
          'aria-label': `价格第 ${index + 1} 行缓存写单价`,
          onChange: (event) => patchPrice(modelKey, { cacheWrite: event.target.value }),
          style: controlStyle(styles.priceNumberInput),
        }),
      )
      })

      const narrowBillingRows = activeModelKeys.map((modelKey, index) => {
        const row = priceConfigFor(billing, modelKey)
        return h(
        'div',
        { key: `price-card-${modelKey}`, style: styles.priceCardNarrow },
        h('input', {
          type: 'text',
          value: modelKey,
          readOnly: true,
          disabled: controlsDisabled,
          'aria-label': `价格第 ${index + 1} 行模型键`,
          style: controlStyle({ width: '100%' }),
        }),
        h(
          'div',
          { style: styles.priceCardFields },
          h(
            'label',
            { style: styles.priceCardField },
            h('span', { style: styles.priceCardLabel }, '输入'),
            h('input', {
              type: 'number',
              min: 0,
              step: 'any',
              value: row.input,
              placeholder: '输入 /M',
              disabled: controlsDisabled,
              'aria-label': `价格第 ${index + 1} 行输入单价`,
              onChange: (event) => patchPrice(modelKey, { input: event.target.value }),
              style: controlStyle(),
            }),
          ),
          h(
            'label',
            { style: styles.priceCardField },
            h('span', { style: styles.priceCardLabel }, '输出'),
            h('input', {
              type: 'number',
              min: 0,
              step: 'any',
              value: row.output,
              placeholder: '输出 /M',
              disabled: controlsDisabled,
              'aria-label': `价格第 ${index + 1} 行输出单价`,
              onChange: (event) => patchPrice(modelKey, { output: event.target.value }),
              style: controlStyle(),
            }),
          ),
          h(
            'label',
            { style: styles.priceCardField },
            h('span', { style: styles.priceCardLabel }, '缓存读'),
            h('input', {
              type: 'number',
              min: 0,
              step: 'any',
              value: row.cacheRead,
              placeholder: '缓存读 /M',
              disabled: controlsDisabled,
              'aria-label': `价格第 ${index + 1} 行缓存读单价`,
              onChange: (event) => patchPrice(modelKey, { cacheRead: event.target.value }),
              style: controlStyle(),
            }),
          ),
          h(
            'label',
            { style: styles.priceCardField },
            h('span', { style: styles.priceCardLabel }, '缓存写'),
            h('input', {
              type: 'number',
              min: 0,
              step: 'any',
              value: row.cacheWrite,
              placeholder: '缓存写 /M',
              disabled: controlsDisabled,
              'aria-label': `价格第 ${index + 1} 行缓存写单价`,
              onChange: (event) => patchPrice(modelKey, { cacheWrite: event.target.value }),
              style: controlStyle(),
            }),
          ),
        ),
      )
      })

      const section = (key, title, hint, children) => h(
        'section',
        { key, style: styles.section },
        h(
          'div',
          { style: styles.sectionHead },
          h('h4', { style: styles.sectionTitle }, title),
          hint === '' ? null : h('span', { style: styles.sectionHint }, hint),
        ),
        children,
      )

      return h(
        'section',
        { style: styles.root },
        h(
          'header',
          { style: styles.header },
          h(
            'p',
            { style: styles.description },
            '给不同任务挑合适的模型；只用配置过的角色，调用会花钱。',
          ),
        ),
        loading ? h('div', { style: { ...styles.note, marginTop: 0 } }, '正在读取模型目录和设置…') : null,
        loadError !== ''
          ? h(
            'div',
            { style: styles.statusError },
            loadError,
            ' ',
            h('button', {
              type: 'button',
              style: styles.secondaryButton,
              onClick: () => setReloadKey((value) => value + 1),
            }, '重试'),
          )
          : null,
        section(
          'roles',
          '角色配置',
          '只配置需要的角色；未配置的角色不会启用对应能力。',
          h('div', { style: styles.roleGrid }, roleCards),
        ),
        section(
          'usage',
          '用量统计',
          '',
          h(
            'div',
            null,
            h(
              'div',
              { style: styles.metricGrid },
              metric('calls', '本月角色调用', formatUsageNumber(monthRole.calls)),
              metric('final', '成稿', formatUsageNumber(monthFinal.calls)),
              metric('chat', '主模型调用', formatUsageNumber(monthChat.calls)),
              metric('router', '路由判定', formatUsageNumber(monthRouter.calls)),
              metric('input', '总输入 token', formatUsageNumber(monthTotals.in)),
              metric('output', '总输出 token', formatUsageNumber(monthTotals.out)),
              metric(
                'estimate',
                '本月估算',
                `≈ ${baseSymbol}${formatBaseAmount(estimateBase, baseDecimals)}`,
              ),
            ),
            h(
              'div',
              { style: styles.note },
              `角色 ${formatUsageNumber(monthRole.in)}/${formatUsageNumber(monthRole.out)} · 主模型 ${formatUsageNumber(monthChat.in)}/${formatUsageNumber(monthChat.out)} · 路由 ${formatUsageNumber(monthRouter.in)}/${formatUsageNumber(monthRouter.out)} · 缓存读 ${formatUsageNumber(monthCacheRead)}/缓存写 ${formatUsageNumber(monthCacheWrite)}`,
            ),
            h(
              'div',
              { style: styles.progressWrap },
              h(
                'div',
                { style: styles.progressLabel },
                `今日 ${formatUsageNumber(todayCalls)} / ${formatUsageNumber(dailyLimitNumber)} 次`,
              ),
              h(
                'div',
                { style: styles.progressTrack },
                h('div', {
                  style: {
                    ...styles.progressFill,
                    width: `${progressPercent}%`,
                    ...(overLimit
                      ? { background: 'var(--dsw-alias-state-error-primary, #d9480f)' }
                      : {}),
                  },
                }),
              ),
            ),
            h(
              'div',
              { style: styles.note },
              `按当前计费口径估算，不含成稿（成稿只记次数）；未配置价格的调用：${formatUsageNumber(monthUnpricedCalls)} 次`,
            ),
            h(
              'div',
              { style: styles.note },
              `按供应商明细：${providerEstimateDetail === '' ? '暂无已计价调用' : providerEstimateDetail}`,
            ),
          ),
        ),
        section(
          'billing',
          '计费口径',
          '',
          h(
            'div',
            null,
            h('h5', { style: styles.subsectionTitle }, '基准货币'),
            h(
              'div',
              { style: styles.fields },
              providerField('币种', renderSelect(
                baseCode,
                currencyChoices,
                (event) => patchBaseCurrency(event.target.value),
                controlsDisabled,
                '基准货币',
              ), '1 1 180px'),
            ),
            h('div', { style: styles.note }, '基准货币用于价格换算和统计显示；符号和小数位在下方币种表中维护。'),
            h('h5', { style: styles.subsectionTitle }, '币种'),
            h(
              'div',
              { style: styles.currencyTable },
              h(
                'div',
                { style: styles.currencyHeader },
                h('span', { style: styles.currencyCodeInput }, '代码'),
                h('span', { style: styles.currencySymbolInput }, '符号'),
                h('span', { style: styles.currencyDecimalsInput }, '小数位'),
              ),
              billingCurrencies,
            ),
            h('button', {
              type: 'button',
              disabled: controlsDisabled,
              onClick: addCurrency,
              style: {
                ...styles.secondaryButton,
                ...(controlsDisabled ? styles.disabledControl : {}),
              },
            }, '+ 添加币种'),
            h('h5', { style: styles.subsectionTitle }, '供应商'),
            h('div', { style: styles.providerGrid }, billingProviders),
            activeProviderIds.length === 0
              ? h('div', { style: styles.note }, '先在角色配置里选择模型，供应商会自动同步到这里。')
              : null,
            h(
              'div',
              { style: styles.note },
              `标价币种只决定价格字段怎么读；单位名称和 1 单位 = ${baseSymbol} 自己填。`,
            ),
            h(
              'div',
              { style: styles.note },
              '分组倍率默认填 1；按供应商实际提供的倍率调整。',
            ),
            h('div', { style: styles.note }, '地址会随请求直接使用，点保存才会记住。'),
            fetchState === null
              ? null
              : h(
                'div',
                {
                  style: {
                    ...(fetchState.kind === 'empty'
                      ? styles.warnNote
                      : (fetchState.kind === 'ok' ? styles.successNote : styles.errorNote)),
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    flexWrap: 'wrap',
                  },
                },
                h('span', { style: { flex: '1 1 220px' } }, fetchState.message),
                fetchState.kind === 'empty' && stringValue(fetchState.suggestedUrl).trim() !== ''
                  ? h('button', {
                    type: 'button',
                    disabled: controlsDisabled,
                    onClick: () => {
                      patchProvider(fetchState.provider, { pricingUrl: fetchState.suggestedUrl })
                      setFetchState({ kind: 'ok', message: '已填入建议地址，点保存才会记住' })
                    },
                    style: {
                      ...styles.secondaryButton,
                      ...(controlsDisabled ? styles.disabledControl : {}),
                    },
                  }, '用这个地址')
                  : null,
              ),
            h('h5', { style: { ...styles.subsectionTitle, marginTop: 14 } }, '模型价格'),
            h(
              'div',
              { style: styles.priceTable },
              narrowPriceLayout
                ? null
                : h(
                  'div',
                  { style: styles.priceHeader },
                  h('span', { style: { ...styles.priceHeaderCell, ...styles.priceHeaderKey } }, '模型键'),
                  h('span', { style: styles.priceHeaderCell }, '输入 /M'),
                  h('span', { style: styles.priceHeaderCell }, '输出 /M'),
                  h('span', { style: styles.priceHeaderCell }, '缓存读 /M'),
                  h('span', { style: styles.priceHeaderCell }, '缓存写 /M'),
                ),
              narrowPriceLayout
                ? h('div', { style: styles.priceCardsNarrow }, narrowBillingRows)
                : billingRows,
            ),
            activeModelKeys.length === 0
              ? h('div', { style: styles.note }, '角色配置里还没有可计价的模型。')
              : null,
            h(
              'div',
              { style: styles.note },
              `单位数 = 用量 × 单价（按标价币种，见币种表） / 1e6 × 分组倍率；基准金额 = 单位数 × 每单位折${baseSymbol}（${baseCode}）。价格表键是 provider/model，价格单位跟随该供应商标价币种。每个供应商用自己的单位名称和换算，合计统一折成基准货币。`,
            ),
          ),
        ),
        section(
          'plugin',
          '插件行为',
          '',
          h(
            'div',
            { style: styles.pluginGrid },
            h(
              'label',
              { style: styles.optionRow },
              h('input', {
                type: 'checkbox',
                checked: routerEnabled,
                disabled: controlsDisabled,
                onChange: (event) => {
                  setRouterEnabled(event.target.checked)
                  setSaveState(null)
                },
                style: styles.checkbox,
              }),
              h(
                'span',
                { style: styles.optionText },
                h('span', { style: styles.optionLabel }, '每轮用快速模型判断该用哪个角色'),
                h(
                  'span',
                  { style: styles.optionDescription },
                  '用「快速回答」的模型判断；会多一次很便宜的调用。关闭则不判断。',
                ),
              ),
            ),
            h(
              'label',
              { style: styles.optionRow },
              h('input', {
                type: 'checkbox',
                checked: autoVerifyEnabled,
                disabled: controlsDisabled,
                onChange: (event) => {
                  setAutoVerifyEnabled(event.target.checked)
                  setSaveState(null)
                },
                style: styles.checkbox,
              }),
              h(
                'span',
                { style: styles.optionText },
                h('span', { style: styles.optionLabel }, '改动文件后自动用「复核」模型核实'),
                h(
                  'span',
                  { style: styles.optionDescription },
                  '仅在工作模型改动文件时于回合结束前触发，用真实 diff 和命令结果复核；未通过会打回返工，主模型本身就是复核模型时自动跳过。',
                ),
              ),
            ),
            h(
              'label',
              { style: styles.optionRow },
              h('span', { style: styles.optionLabel }, '自动核实最多返工次数'),
              h('input', {
                type: 'number',
                min: 1,
                max: 5,
                step: 1,
                value: autoVerifyMaxRetries,
                disabled: controlsDisabled || !autoVerifyEnabled,
                'aria-label': '自动核实最多返工次数',
                onChange: (event) => {
                  setAutoVerifyMaxRetries(event.target.value)
                  setSaveState(null)
                },
                style: controlStyle({ width: 120, flex: '0 0 120px' }),
              }),
            ),
            h(
              'label',
              { style: styles.optionRow },
              h('span', { style: styles.optionLabel }, '每日角色调用上限'),
              h('input', {
                type: 'number',
                min: 1,
                max: 200,
                step: 1,
                value: dailyLimit,
                disabled: controlsDisabled,
                'aria-label': '每日角色调用上限',
                onChange: (event) => {
                  setDailyLimit(event.target.value)
                  setSaveState(null)
                },
                style: controlStyle({ width: 120, flex: '0 0 120px' }),
              }),
            ),
          ),
        ),
        h(
          'div',
          { style: styles.footer },
          h('button', {
            type: 'button',
            disabled: controlsDisabled,
            onClick: () => { void save() },
            style: {
              ...styles.button,
              ...(controlsDisabled ? styles.buttonDisabled : {}),
            },
          }, saving ? '保存中…' : '保存'),
          saveState !== null
            ? h(
              'span',
              { style: saveState.kind === 'ok' ? styles.statusOk : styles.statusError },
              saveState.message,
            )
            : null,
          h('span', { style: styles.footerNote }, '保存后立即生效，无需重启。'),
        ),
      )
    }

    function SessionModelBadge({ sessionId, useProjection }) {
      const projection = useProjection('modelSelection')
      const selection = projection?.next ?? projection?.lastUsed
      if (!selection) return null
      const label = `${selection.provider} / ${selection.model}`
      const effort = selection.reasoningEffort ? `，推理档 ${selection.reasoningEffort}` : ''
      return h('span', {
        title: `当前会话使用的模型：${label}${effort}`,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          maxWidth: 260,
          padding: '1px 8px',
          border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
          borderRadius: 999,
          background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,.08))',
          color: 'var(--dsw-alias-label-secondary, #666)',
          font: 'inherit',
          fontSize: 11,
          lineHeight: 1.6,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
      }, label)
    }

    function SessionRolesToggle({ sessionId }) {
      const [enabled, setEnabled] = React.useState(true)

      React.useEffect(() => {
        if (sessionId === undefined || sessionId === null) return undefined
        const controller = new AbortController()
        let alive = true
        const load = async () => {
          try {
            const token = readToken()
            if (token === '') return
            const url = `${SESSION_POLICY_URL}?sessionId=${encodeURIComponent(String(sessionId))}`
            const response = await fetch(url, {
              headers: { [TOKEN_HEADER]: token },
              signal: controller.signal,
              cache: 'no-store',
              credentials: 'same-origin',
            })
            if (!response.ok) return
            let data
            try {
              data = await response.json()
            } catch {
              return
            }
            if (alive && isObject(data) && typeof data.enabled === 'boolean') {
              setEnabled(data.enabled)
            }
          } catch {
            // Keep the current display when the policy cannot be read.
          }
        }
        void load()
        return () => {
          alive = false
          controller.abort()
        }
      }, [sessionId])

      const toggle = async () => {
        const next = !enabled
        try {
          const token = readToken()
          if (token === '') return
          const response = await fetch(SESSION_POLICY_URL, {
            method: 'POST',
            headers: {
              [TOKEN_HEADER]: token,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ sessionId: String(sessionId), enabled: next }),
            cache: 'no-store',
            credentials: 'same-origin',
          })
          if (!response.ok) return
          let data
          try {
            data = await response.json()
          } catch {
            data = undefined
          }
          setEnabled(isObject(data) && typeof data.enabled === 'boolean' ? data.enabled : next)
        } catch {
          // Keep the current display when the policy cannot be written.
        }
      }

      return h('button', {
        type: 'button',
        title: '本会话是否启用模型分工（review / verify_facts / diagnose / switch_role）。关闭后不自动判定，角色工具不可用。',
        'aria-pressed': enabled,
        onClick: () => { void toggle() },
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          padding: '1px 8px',
          border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
          borderRadius: 999,
          background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,.08))',
          color: 'var(--dsw-alias-label-secondary, #666)',
          font: 'inherit',
          fontSize: 11,
          lineHeight: 1.6,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          opacity: enabled ? 1 : 0.55,
        },
      }, enabled ? '角色 开' : '角色 关')
    }

    function apply(ctx) {
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: 'dsh-role-router',
        id: 'dsh-role-router',
      }, ModelRolesSettings))
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'model-roles-session-model',
        order: -30,
      }, SessionModelBadge))
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'model-roles-session-toggle',
        order: -25,
      }, SessionRolesToggle))
    }

    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
