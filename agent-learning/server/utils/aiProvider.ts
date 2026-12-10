export type ProviderApiStyle = 'openai' | 'anthropic';

export interface ProviderConfig {
  canonicalName: string;
  baseUrl: string;
  apiStyle: ProviderApiStyle;
  models: {
    default: string;
    reasoning: string;
  };
}

// AI提供者配置映射
const PROVIDER_CONFIG_MAP: Record<string, ProviderConfig> = {
  anthropic: {
    canonicalName: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1/messages',
    apiStyle: 'anthropic',
    models: {
      default: process.env.ANTHROPIC_MODEL_DEFAULT || 'claude-haiku-5-5',
      reasoning: process.env.ANTHROPIC_MODEL_REASONING || 'claude-sonnet-5-5'
    }
  },
  openai: {
    canonicalName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    apiStyle: 'openai',
    models: {
      default: configuredGptModel(process.env.OPENAI_MODEL_DEFAULT, 'gpt-6-luna'),
      reasoning: configuredGptModel(process.env.OPENAI_MODEL_REASONING, 'gpt-6.2-sol')
    }
  },
  google: {
    canonicalName: 'Google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    apiStyle: 'openai',
    models: {
      default: process.env.GOOGLE_MODEL_DEFAULT || 'gemini-3.5-flash-lite',
      reasoning: process.env.GOOGLE_MODEL_REASONING || 'gemini-3.8-flash'
    }
  },
  moonshot: {
    canonicalName: 'Moonshot',
    baseUrl: 'https://api.moonshot.cn/v1/chat/completions',
    apiStyle: 'openai',
    models: {
      default: process.env.MOONSHOT_MODEL_DEFAULT || 'kimi-k2.6',
      reasoning: process.env.MOONSHOT_MODEL_REASONING || 'kimi-k2.6'
    }
  },
  deepseek: {
    canonicalName: 'Deepseek',
    baseUrl: 'https://api.deepseek.com/v1/chat/completions',
    apiStyle: 'openai',
    models: {
      default: process.env.DEEPSEEK_MODEL_DEFAULT || 'deepseek-flash',
      reasoning: process.env.DEEPSEEK_MODEL_REASONING || 'deepseek-v4-pro'
    }
  },
  qwen: {
    canonicalName: 'Qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    apiStyle: 'openai',
    models: {
      default: process.env.QWEN_MODEL_DEFAULT || 'qwen-plus',
      reasoning: process.env.QWEN_MODEL_REASONING || 'qwen-max'
    }
  },
  glm: {
    canonicalName: 'GLM',
    baseUrl: process.env.GLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    apiStyle: 'openai',
    models: {
      default: process.env.GLM_MODEL || 'glm-4',
      reasoning: process.env.GLM_MODEL_FAST || 'glm-4-flash'
    }
  }
};

export const resolveProviderConfig = (providerName: string): ProviderConfig | null => {
  const key = providerName.trim().toLowerCase();
  return Object.hasOwn(PROVIDER_CONFIG_MAP, key) ? PROVIDER_CONFIG_MAP[key] : null;
};

export function canonicalOfficialModelId(provider: ProviderConfig, model: string): string {
  if (provider.canonicalName !== 'Deepseek') return model;
  switch (model.toLowerCase()) {
    case 'deepseek-flash':
    case 'deepseek-v4-flash':
    case 'deepseek-v4-flash-vision-exp':
    case 'deepseek-v4.1-flash':
      return 'deepseek-flash';
    case 'deepseek-v4-pro':
      return 'deepseek-v4-pro';
    default:
      return model;
  }
}

export const getModelByMode = (provider: ProviderConfig, mode: number): string =>
  canonicalOfficialModelId(provider, mode === 1 ? provider.models.reasoning : provider.models.default);

export const getProviderModelsEndpoint = (provider: ProviderConfig): string | null => {
  const key = provider.canonicalName.trim().toLowerCase();
  if (key === 'google') return null;

  if (key === 'anthropic') return 'https://api.anthropic.com/v1/models';
  if (key === 'openai') return 'https://api.openai.com/v1/models';
  if (key === 'deepseek') return 'https://api.deepseek.com/v1/models';
  if (key === 'moonshot') return 'https://api.moonshot.cn/v1/models';
  if (key === 'qwen') return 'https://dashscope.aliyuncs.com/compatible-mode/v1/models';
  if (key === 'glm') return 'https://open.bigmodel.cn/api/paas/v4/models';

  return null;
};

export const extractModelIdsFromResponse = (payload: unknown): string[] => {
  const ids = new Set<string>();
  const pushId = (value: unknown) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed) return;
    ids.add(trimmed);
  };

  const readArray = (arr: unknown[]) => {
    arr.forEach((item) => {
      if (typeof item === 'string') {
        pushId(item);
        return;
      }
      if (item && typeof item === 'object') {
        const row = item as Record<string, unknown>;
        // Some catalogs include both an API ID and a human-facing name.
        pushId([row.id, row.model, row.name].find(value => typeof value === 'string' && value.trim()));
      }
    });
  };

  if (payload && typeof payload === 'object') {
    const body = payload as Record<string, unknown>;
    if (Array.isArray(body.data)) readArray(body.data);
    if (Array.isArray(body.models)) readArray(body.models);

    const result = body.result;
    if (result && typeof result === 'object') {
      const resultObj = result as Record<string, unknown>;
      if (Array.isArray(resultObj.models)) readArray(resultObj.models);
      if (Array.isArray(resultObj.data)) readArray(resultObj.data);
    }
  }

  return [...ids];
};

const matchPreferredModel = (models: string[], candidates: string[]): string | null => {
  const lowerMap = new Map(models.map((m) => [m.toLowerCase(), m]));
  for (const candidate of candidates) {
    const hit = lowerMap.get(candidate.toLowerCase());
    if (hit) return hit;
  }
  return null;
};

const getFallbackCandidates = (provider: ProviderConfig, mode: number): string[] => {
  const key = provider.canonicalName.trim().toLowerCase();
  if (key === 'deepseek') {
    return mode === 1 ? ['deepseek-flash'] : ['deepseek-v4-pro'];
  }

  if (key === 'openai') {
    return mode === 1 ? ['gpt-6.2-sol', 'gpt-6.2-astra'] : ['gpt-6-luna', 'gpt-6.2-sol'];
  }

  if (key === 'anthropic') {
    if (mode === 1) return ['claude-sonnet-5-5', 'claude-sonnet-5'];
    return ['claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-5'];
  }

  if (key === 'google') {
    if (mode === 1) return ['gemini-3.8-flash', 'gemini-3.5-flash-lite'];
    return ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'];
  }

  return [];
};

export const getTextModelCatalog = () => Object.values(PROVIDER_CONFIG_MAP).map(provider => ({
  provider: provider.canonicalName,
  models: officialTextModels(provider, [provider.models.default, ...getFallbackCandidates(provider, 0), provider.models.reasoning]),
  capabilities: ['text'] as const,
}));

const textFamilies: Record<string, RegExp> = {
  Anthropic: /^claude-(?:haiku|sonnet|opus|fable)-\d/i,
  Google: /^gemini-\d/i,
  Moonshot: /^(?:kimi-|moonshot-v1-)/i,
  Deepseek: /^deepseek-/i,
  Qwen: /^(?:qwen|qwq)/i,
  GLM: /^glm-\d/i,
};

const nonChatModel = /(?:^|[-_.])(?:image|video|audio|voice|asr|tts|stt|realtime|embedding|embed|transcribe|live|ocr|rerank|moderation|computer-use|deep-research|codex|cyber|search|instruct)(?:[-_.]|$)/i;

function relayModelName(id: string) {
  return id.slice(id.lastIndexOf('/') + 1).split(':', 1)[0];
}

function gptMajorVersion(id: string) {
  return Number(/^(?:chat)?gpt-?(\d+)/i.exec(relayModelName(id))?.[1]);
}

function configuredGptModel(id: string | undefined, fallback: string) {
  return id && isCurrentGptModel(id) ? id : fallback;
}

export function isCurrentGptModel(id: string) {
  return gptMajorVersion(id) >= 6;
}

export function isOlderGptModel(id: string) {
  return gptMajorVersion(id) < 6;
}

export function officialTextModels(provider: ProviderConfig, ids: string[]) {
  const openAi = provider.canonicalName === 'OpenAI';
  const family = textFamilies[provider.canonicalName];
  const unsupported = /(?:^|[-_.])(?:omni|pro-\d{4})(?:[-_.]|$)/i;
  return [...new Set(ids.map(id => canonicalOfficialModelId(provider, id)))].filter(id => id.length <= 200 && !nonChatModel.test(id) && !unsupported.test(id) &&
    (openAi ? isCurrentGptModel(id) && !/-pro(?:-|$)/i.test(id) : family?.test(id)))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 100);
}

export function relayTextModels(provider: ProviderConfig, ids: string[]) {
  const { canonicalName } = provider;
  const family = canonicalName === 'Anthropic' ? /^claude-/i
    : canonicalName === 'Qwen' ? /^(?:qwen|qwq|qvq)/i
    : textFamilies[canonicalName];
  return ids.filter(id => {
    const model = relayModelName(id);
    return /^[\w./:+@-]{1,200}$/.test(id) && !nonChatModel.test(model) &&
      (canonicalName === 'OpenAI' ? isCurrentGptModel(model) : family?.test(model));
  }).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
}

export const pickBestModelFromList = (
  provider: ProviderConfig,
  mode: number,
  models: string[]
): string => {
  if (models.length === 0) return getModelByMode(provider, mode);

  const preferred = [getModelByMode(provider, mode), ...getFallbackCandidates(provider, mode)];
  const matched = matchPreferredModel(models, preferred);
  if (matched) return matched;

  return models[0];
};

const getVersionByModelName = (providerName: string, modelName: string): string => {
  const key = providerName.trim().toLowerCase();
  const model = modelName.trim().toLowerCase();

  if (key === 'deepseek') {
    if (model === 'deepseek-chat') return process.env.DEEPSEEK_MODEL_DEFAULT_VERSION || 'v3';
    if (model === 'deepseek-reasoner') return process.env.DEEPSEEK_MODEL_REASONING_VERSION || 'r1';

    const matched = model.match(/deepseek[-_]?v?(\d+(?:\.\d+)*)/i);
    if (matched?.[1]) return `v${matched[1]}`;
  }

  if (key === 'glm') {
    if (model.includes('glm-4')) return process.env.GLM_MODEL_VERSION || 'v4';
  }

  return modelName;
};

export const getModelVersionByMode = (provider: ProviderConfig, mode: number): string => {
  const modelName = getModelByMode(provider, mode);
  return getVersionByModelName(provider.canonicalName, modelName);
};
