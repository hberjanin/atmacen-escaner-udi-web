const GS1_RULES = [
  { ai: "00", key: "sscc", length: 18, numeric: true, label: "SSCC / contenedor logistico" },
  { ai: "01", key: "di", length: 14, label: "UDI-DI / GTIN" },
  { ai: "02", key: "containedGtin", length: 14, label: "GTIN de articulos contenidos" },
  { ai: "10", key: "lot", max: 20, variable: true, label: "Lote" },
  { ai: "11", key: "manufacturingDate", length: 6, date: true, label: "Fabricacion" },
  { ai: "13", key: "packagingDate", length: 6, date: true, label: "Envasado" },
  { ai: "15", key: "bestBeforeDate", length: 6, date: true, label: "Consumir preferentemente antes de" },
  { ai: "16", key: "sellByDate", length: 6, date: true, label: "Fecha limite de venta" },
  { ai: "17", key: "expiry", length: 6, date: true, label: "Caducidad" },
  { ai: "20", key: "variant", length: 2, numeric: true, label: "Variante de producto" },
  { ai: "21", key: "serial", max: 20, variable: true, label: "Serie" },
  { ai: "22", key: "consumerProductVariant", max: 20, variable: true, label: "Variante de producto" },
  { ai: "30", key: "quantity", max: 8, variable: true, numeric: true, label: "Cantidad" },
  { ai: "37", key: "containedCount", max: 8, variable: true, numeric: true, label: "Cantidad contenida" },
  { ai: "240", key: "additionalProductId", max: 30, variable: true, label: "Identificacion adicional de producto" },
  { ai: "241", key: "customerPartNumber", max: 30, variable: true, label: "Numero de pieza del cliente" },
  { ai: "242", key: "madeToOrderVariation", max: 6, variable: true, label: "Variante bajo pedido" },
  { ai: "243", key: "packagingComponentNumber", max: 20, variable: true, label: "Numero de componente de embalaje" },
  { ai: "250", key: "secondarySerial", max: 30, variable: true, label: "Serie secundaria" },
  { ai: "251", key: "sourceReference", max: 30, variable: true, label: "Referencia a entidad fuente" },
  { ai: "3103", key: "netWeightKg", length: 6, numeric: true, label: "Peso neto (kg)" },
  { ai: "3922", key: "priceToPay", max: 15, variable: true, numeric: true, label: "Importe a pagar" },
  { ai: "7003", key: "expirationDateTime", length: 10, dateTime: true, label: "Caducidad con hora" },
  { ai: "8003", key: "grai", max: 30, variable: true, label: "GRAI / activo retornable" },
  { ai: "8004", key: "giai", max: 30, variable: true, label: "GIAI / identificador individual de activo" },
  { ai: "8008", key: "productionDateTime", max: 12, variable: true, dateTime: true, label: "Fecha y hora de produccion" },
  { ai: "8012", key: "softwareVersion", max: 20, variable: true, label: "Version de software" },
  { ai: "8013", key: "gmnBasicUdiDi", max: 30, variable: true, label: "GMN / Basic UDI-DI" }
].sort((a, b) => b.ai.length - a.ai.length);

function parseUdi(raw) {
  const value = normalizeRawCode(raw);
  if (!value) return null;
  if (value.startsWith("+")) return parseHibc(value);
  return parseGs1(value);
}

function parseGs1(raw) {
  const value = normalizeRawCode(raw);
  const data = value.includes("(") ? parseGs1Parenthesized(value) : parseGs1Plain(value);
  data.raw = raw;
  finalizeGs1(data, raw);
  return data;
}

function normalizeRawCode(raw) {
  return String(raw || "")
    .trim()
    .replace(/^\]([A-Za-z]\d)/, "")
    .replace(/<GS>|\\u001d|\\x1d|\u001d|\x1d/g, "|")
    .replace(/\s+/g, "");
}

function parseGs1Parenthesized(raw) {
  const data = { standard: "GS1", raw };
  const matches = [...raw.matchAll(/\((\d{2,4})\)([^(]*)/g)];
  for (const match of matches) {
    const rule = GS1_RULES.find((candidate) => candidate.ai === match[1]);
    if (!rule) continue;
    data[rule.key] = cleanGs1Value(match[2], rule);
  }
  return data;
}

function parseGs1Plain(raw) {
  const text = raw.replace(/[()]/g, "");
  const data = { standard: "GS1", raw, ambiguities: [] };
  let index = 0;

  while (index < text.length) {
    const rule = GS1_RULES.find((candidate) => text.startsWith(candidate.ai, index));
    if (!rule) {
      index += 1;
      continue;
    }

    index += rule.ai.length;
    if (rule.variable) {
      const end = findVariableEnd(text, index, rule, data);
      data[rule.key] = cleanGs1Value(text.slice(index, end), rule);
      index = text[end] === "|" ? end + 1 : end;
    } else {
      data[rule.key] = cleanGs1Value(text.slice(index, index + rule.length), rule);
      index += rule.length;
    }
  }

  return data;
}

function finalizeGs1(data, raw) {
  data.ambiguities = [...(data.ambiguities || []), ...detectGs1Ambiguities(data, raw)];
  for (const rule of GS1_RULES) {
    if (rule.date && data[rule.key]) data[rule.key] = normalizeGs1Date(data[rule.key]);
    if (rule.dateTime && data[rule.key]) data[rule.key] = normalizeGs1DateTime(data[rule.key]);
  }
  data.gtinInfo = analyzeGtin(data.di || data.containedGtin || "");
  data.warnings = buildGs1Warnings(data);
  data.identity = data.di || data.containedGtin || data.lot || data.serial || raw;
  if (!data.di && !data.containedGtin && !data.lot && !data.serial && !data.expiry) {
    data.standard = "No identificado";
  }
}

function cleanGs1Value(value, rule) {
  const clean = String(value || "").replace(/\|/g, "").trim();
  if (rule.numeric || rule.date || rule.dateTime || rule.key === "di" || rule.key === "containedGtin") {
    return clean.replace(/\D/g, "");
  }
  return clean;
}

function findVariableEnd(text, start, rule, data = null) {
  const separator = text.indexOf("|", start);
  if (separator >= 0 && separator <= start + rule.max) return separator;

  const limit = Math.min(text.length, start + rule.max);
  const candidates = [];
  const variableCandidates = [];
  for (let pos = start + 1; pos <= limit; pos += 1) {
    const matches = GS1_RULES.filter((candidate) => text.startsWith(candidate.ai, pos));
    for (const nextRule of matches) {
      if (nextRule.variable) {
        if (!rule.dateTime && nextRule.ai !== rule.ai) variableCandidates.push({ pos, nextRule });
        continue;
      }
      if (
        looksLikeValidAiValue(text, pos + nextRule.ai.length, nextRule) &&
        canParseRemainderAfterFixedAi(text, pos, nextRule)
      ) {
        candidates.push({ pos, nextRule });
      }
    }
  }
  const selected = selectVariableEndCandidate(text, start, rule, candidates);
  if (selected) {
    for (const candidate of variableCandidates.filter((entry) => entry.pos < selected.pos)) {
      data?.ambiguities?.push(buildVariableAmbiguity(rule, candidate.nextRule, candidate.pos, "possible-variable-ai"));
    }
    return selected.pos;
  }
  for (const candidate of variableCandidates) {
    data?.ambiguities?.push(buildVariableAmbiguity(rule, candidate.nextRule, candidate.pos, "possible-variable-ai"));
  }
  if (limit < text.length || limit === start + rule.max) {
    data?.ambiguities?.push(buildVariableAmbiguity(rule, null, limit, "max-length-without-separator"));
  }
  return limit;
}

function selectVariableEndCandidate(text, start, rule, candidates) {
  if (!candidates.length) return null;
  return candidates
    .map((candidate) => ({
      ...candidate,
      score: scoreVariableEndCandidate(text, start, rule, candidate.pos, candidate.nextRule)
    }))
    .sort((a, b) => b.score - a.score || a.pos - b.pos || b.nextRule.ai.length - a.nextRule.ai.length)[0];
}

function scoreVariableEndCandidate(text, start, rule, pos, nextRule) {
  const value = text.slice(start, pos);
  const trailingDigits = value.match(/\d+$/)?.[0] || "";
  let score = 0;
  if (value.length >= 2) score += 2;
  if (value.length >= 4) score += 2;
  if (/[A-Za-z]/.test(value)) score += 2;
  if (nextRule.ai.length >= 4) score += 5;
  if (nextRule.date || nextRule.dateTime) score += 4;
  if (nextRule.key === "di" || nextRule.key === "containedGtin") score -= 3;
  if ((nextRule.key === "di" || nextRule.key === "containedGtin") && /[A-Za-z]/.test(value) && /^\d{1,3}$/.test(trailingDigits)) score -= 6;
  if (rule.key === "lot" && /LOT|LOTE|BATCH/i.test(value)) score += 2;
  if (rule.key === "serial" && /SN|SER/i.test(value)) score += 2;
  return score;
}

function buildVariableAmbiguity(currentRule, nextRule, position, reason) {
  return {
    ai: currentRule.ai,
    nextAi: nextRule?.ai || "",
    position,
    reason
  };
}

function detectGs1Ambiguities(data, raw) {
  const text = normalizeRawCode(raw);
  if (!text || text.includes("(") || text.includes("|")) return [];
  const ambiguities = [];
  for (const rule of GS1_RULES.filter((candidate) => candidate.variable && !candidate.dateTime && data[candidate.key])) {
    const value = String(data[rule.key]);
    const valueStart = text.indexOf(`${rule.ai}${value}`) + rule.ai.length;
    if (valueStart < rule.ai.length) continue;
    for (const possible of GS1_RULES.filter((candidate) => candidate.variable && candidate.ai !== rule.ai)) {
      const offset = value.indexOf(possible.ai);
      if (offset > 0) {
        ambiguities.push(buildVariableAmbiguity(rule, possible, valueStart + offset, "variable-ai-inside-value"));
      }
    }
  }
  return ambiguities;
}

function canParseRemainderAfterFixedAi(text, aiStart, rule) {
  const nextIndex = aiStart + rule.ai.length + rule.length;
  if (nextIndex >= text.length) return true;
  const nextRule = GS1_RULES.find((candidate) => text.startsWith(candidate.ai, nextIndex));
  if (!nextRule) return false;
  if (!looksLikeValidAiValue(text, nextIndex + nextRule.ai.length, nextRule)) return false;
  if (nextRule.variable) return true;
  return canParseRemainderAfterFixedAi(text, nextIndex, nextRule);
}

function looksLikeValidAiValue(text, valueStart, rule) {
  if (rule.variable) return valueStart < text.length;
  const value = text.slice(valueStart, valueStart + rule.length);
  if (value.length !== rule.length) return false;
  if (rule.key === "di" || rule.key === "containedGtin") return /^\d{14}$/.test(value);
  if (rule.date) return isPlausibleGs1Date(value);
  if (rule.dateTime) return isPlausibleGs1Date(value.slice(0, 6));
  return true;
}

function isPlausibleGs1Date(value) {
  if (!/^\d{6}$/.test(value)) return false;
  const month = Number(value.slice(2, 4));
  const day = Number(value.slice(4, 6));
  return month >= 1 && month <= 12 && day >= 0 && day <= 31;
}

function analyzeGtin(value) {
  const raw = String(value || "").replace(/\D/g, "");
  if (!raw) return null;

  const normalized14 = raw.length <= 14 ? raw.padStart(14, "0") : raw;
  const withoutLeadingZero = normalized14.replace(/^0+/, "");
  const variants = [...new Set([
    raw,
    normalized14,
    normalized14.slice(1),
    normalized14.slice(2),
    withoutLeadingZero
  ].filter((candidate) => [8, 12, 13, 14].includes(candidate.length)))];

  return {
    raw,
    normalized14,
    display: normalized14,
    isValidLength: [8, 12, 13, 14].includes(raw.length),
    checkDigitValid: isValidGtinCheckDigit(normalized14),
    gtin13: normalized14.startsWith("0") ? normalized14.slice(1) : "",
    upc12: normalized14.startsWith("00") ? normalized14.slice(2) : "",
    lookupCandidates: variants
  };
}

function isValidGtinCheckDigit(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (![8, 12, 13, 14].includes(digits.length)) return false;
  const body = digits.slice(0, -1).split("").reverse().map(Number);
  const sum = body.reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);
  const expected = (10 - (sum % 10)) % 10;
  return expected === Number(digits.at(-1));
}

function buildGs1Warnings(data) {
  const warnings = [];
  for (const warning of formatGs1AmbiguityWarnings(data.ambiguities)) {
    warnings.push(warning);
  }
  if (data.containedGtin && !data.containedCount) {
    warnings.push("AI 02 suele ir acompanado de AI 37 (cantidad contenida). No aparece en este codigo.");
  }
  if (data.containedGtin && !data.di) {
    warnings.push("No aparece AI 01. Se usa AI 02 como identificador operativo, pero no es UDI-DI primario.");
  }
  if (!data.di && !data.containedGtin) {
    warnings.push("No aparece AI 01 ni AI 02. No hay UDI-DI/GTIN para identificar el producto o consultar datos online.");
  }
  if (data.gtinInfo && !data.gtinInfo.checkDigitValid) {
    warnings.push("El digito de control del GTIN no valida. Puede haber lectura incompleta o formato no GTIN.");
  }
  if (!data.expiry) {
    warnings.push("No aparece AI 17 de caducidad.");
  }
  return warnings;
}

function formatGs1AmbiguityWarnings(ambiguities = []) {
  const seen = new Set();
  return ambiguities
    .map((entry) => {
      const next = entry.nextAi ? ` antes del posible AI ${entry.nextAi}` : "";
      const detail = entry.reason === "max-length-without-separator"
        ? `El AI ${entry.ai} es de longitud variable y se ha leido hasta su longitud maxima sin separador FNC1/GS.`
        : `El AI ${entry.ai} es de longitud variable y podria terminar${next}, pero falta separador FNC1/GS.`;
      return `Parseo ambiguo: ${detail} Verifica el dato en la etiqueta.`;
    })
    .filter((message) => {
      if (seen.has(message)) return false;
      seen.add(message);
      return true;
    });
}

function parseHibc(raw) {
  const clean = raw.trim();
  const parts = clean.slice(1).split("/");
  return {
    standard: "HIBC probable",
    raw,
    di: parts[0] || clean,
    lot: parts[1] || "",
    serial: parts[2] || "",
    identity: parts[0] || clean
  };
}

function normalizeGs1Date(value) {
  if (!value || value.length !== 6) return "";
  const year = Number(value.slice(0, 2));
  const fullYear = year >= 80 ? `19${value.slice(0, 2)}` : `20${value.slice(0, 2)}`;
  const month = value.slice(2, 4);
  const day = value.slice(4, 6);
  if (day === "00") {
    const lastDay = new Date(Number(fullYear), Number(month), 0).getDate();
    return `${fullYear}-${month}-${String(lastDay).padStart(2, "0")}`;
  }
  return `${fullYear}-${month}-${day}`;
}

function normalizeGs1DateTime(value) {
  const clean = String(value || "").replace(/\D/g, "");
  if (clean.length < 6) return clean;
  const date = normalizeGs1Date(clean.slice(0, 6));
  if (!date || clean.length < 10) return date;
  const hour = clean.slice(6, 8);
  const minute = clean.slice(8, 10);
  const second = clean.length >= 12 ? `:${clean.slice(10, 12)}` : "";
  return `${date} ${hour}:${minute}${second}`;
}


export { parseUdi, normalizeRawCode, analyzeGtin };
