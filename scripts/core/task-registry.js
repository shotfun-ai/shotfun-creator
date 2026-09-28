export const REGISTRY_VERSION = '2026.09.28.1'

/**
 * ShotFun 任务注册表。
 *
 * 统一维护模型别名、taskCode、能力标签和未验证价格信息，避免 CLI
 * 与 service 分散硬编码同一批 OpenAPI 任务。
 */
const PRICE_UNKNOWN = Object.freeze({
  // credits：一次调用消耗的积分数；未知时置 0，避免误导成本估算。
  credits: 0,
  // pricePerCall：兼容旧字段名，含义与 credits 相同。
  pricePerCall: 0,
  // priceTier：成本分层，驱动模型选择和高成本确认逻辑。
  priceTier: 'unverified',
  // currency：成本单位，目前统一按积分计算。
  currency: 'credits',
  // verified：价格是否经过真实账单或后端配置校验。
  verified: false,
})

const AUDIO_TTS_PRICE = Object.freeze({
  credits: 3,
  priceTier: 'low',
  unit: 'per_second',
  display: '3 credits/秒',
  verified: true,
})

const AUDIO_CLONE_DIRECT_PRICE = Object.freeze({
  credits: 2,
  priceTier: 'low',
  unit: 'per_second',
  display: '2 credits/秒',
  verified: true,
})

const SEED_AUDIO_PRICE = Object.freeze({
  credits: 5,
  priceTier: 'low',
  unit: 'per_second',
  display: '5积分/秒（0.02元/秒）',
  verified: true,
})

const SD2_ASSET_GROUP_TASK_CODES = Object.freeze({
  CN: 'agent_sd2_volengine_asset_group_create',
  EN: 'agent_sd2_volengine_asset_group_create',
})

const SD2_ASSET_CREATE_TASK_CODES = Object.freeze({
  CN: 'agent_sd2_volengine_asset_create',
  EN: 'agent_sd2_volengine_asset_create',
})

/**
 * 任务定义字段说明：
 * - id：registry 内部稳定 ID，用于 workflow sidecar、成本估算和断点续跑。
 * - key：CLI / service 面向调用方暴露的短别名，例如 --model nano2。
 * - label：给 catalog、日志和调试输出看的可读名称，不参与 OpenAPI 请求。
 * - taskCode：后端 OpenAPI 接收的业务任务编码，是实际提交任务的核心字段。
 * - taskCodeByRegion：会员区域路由；每个任务都显式配置 CN/EN 的实际 taskCode。
 * - resolution / durationSeconds：模型级默认规格，service 构造 inputParams 时可复用。
 * - assetPipeline：素材报白模式的处理流程配置，如资产组复用、创建资产、返回资产引用。
 * - price：成本信息；未验证价格必须保留 verified=false。
 * - taxonomy：业务分类，用于 catalog 分组和展示。
 * - selection：模型选择元数据，影响 AI 决策、排序和推荐说明。
 * - supports：能力硬约束，service 会用它阻断不支持的输入。
 * - inputDefaults：写入最终 inputParams 的 task 级默认入参，优先级低于用户显式入参。
 * - inputLocked：写入最终 inputParams 的 task 级固化入参，优先级高于用户显式入参。
 * - inputConstraints：最终 inputParams 的 task 级校验规则，用于表达最小时长、枚举等限制。
 * - mediaConstraints：模型级媒体限制元数据，用于表达数量、尺寸、格式、时长和文件大小等约束。
 * - inputFormat：后端任务使用的 inputParams 结构；默认 standard，特殊任务可声明专用适配格式。
 * - recommendedFor：简短推荐场景，作为 selection.scenarios 的兜底来源。
 *
 * 嵌套字段说明：
 * - price.credits / pricePerCall：单次调用积分成本；pricePerCall 是兼容字段。
 * - price.priceTier：成本等级，影响是否需要用户确认高成本调用。
 * - price.currency：成本单位；price.verified 表示价格是否已核验。
 * - taxonomy.primary / secondary：一级/二级业务分类，仅用于展示和文档。
 * - selection.recommendationScore：1-10 推荐分，越高越优先。
 * - selection.scenarios：适用场景关键词，用于语义匹配和 catalog 展示。
 * - selection.highlights / tradeoffs：推荐理由和取舍说明。
 * - selection.tags：机器可读标签，用于 default、reference_image 等规则辅助判断。
 * - selection.qualityTier / speedTier：可选质量/速度分层，供后续选择器扩展。
 * - supports.referenceImage：是否允许参考图输入。
 * - supports.imageEdit：是否支持图片编辑/合成。
 * - supports.assetMode：是否支持先创建素材再用 Asset:// 引用。
 * - supports.directUrlMode：是否支持直接把 URL 传给后端任务。
 * - inputConstraints.<field>.min / max：数值下限/上限。
 * - inputConstraints.<field>.exclusiveMin / exclusiveMax：是否使用开区间边界。
 * - inputConstraints.<field>.enumValues：允许的离散取值列表。
 * - inputConstraints.<field>.maxLength / maxItems：字符串字符数或数组元素数上限。
 * - inputConstraints.<field>.integer：数值必须为整数。
 */
const TASK_DEFINITIONS = Object.freeze([
  imageTask({
    id: 'image.gpt_image2',
    key: 'gpt-image2',
    label: 'GPT Image2 cheap image generation',
    taskCodeByRegion: {
      CN: 'agent_ti2i_gpt_image2_cheap',
      EN: 'agent_ti2i_gpt_image2_cheap',
    },
    price: { credits: 55, priceTier: 'standard' },
    taxonomy: { primary: '图片生成', secondary: '文图生图' },
    selection: {
      recommendationScore: 10,
      scenarios: ['所有场景'],
      highlights: ['理解力最高的模型', '默认 2K 分辨率'],
      tags: ['gpt-image2', 'default', 'reference_image', 'image_edit', 'quality'],
    },
    supports: { referenceImage: true, imageEdit: true },
    recommendedFor: ['default image generation', 'highest-comprehension image generation and edit'],
  }),
  imageTask({
    id: 'image.nano2',
    key: 'nano2',
    label: 'Nano2 image generation',
    taskCodeByRegion: {
      CN: 'agent_ti2i_nano2_cheap',
      EN: 'agent_ti2i_nano2_cheap',
    },
    price: { credits: 60, priceTier: 'standard', verified: true },
    taxonomy: { primary: '图片生成', secondary: '文图生图' },
    selection: {
      recommendationScore: 9,
      scenarios: ['所有场景'],
      highlights: ['综合能力最好的模型', '默认 2K 分辨率'],
      tags: ['shotfun_nanobanana_2', '香蕉2', 'gemini3.1-image-flash-preview', 'nanobanana2', 'reference_image', 'image_edit', 'balanced'],
    },
    supports: { referenceImage: true, imageEdit: true },
    inputDefaults: { generateAudio: true },
    inputConstraints: {
      durationSeconds: { min: 4, exclusiveMin: true },
    },
    recommendedFor: ['reference image edit', 'image composition'],
  }),
  imageTask({
    id: 'image.seedream5',
    key: 'seedream5',
    label: 'Seedream 5.0 image generation',
    taskCodeByRegion: {
      CN: 'agent_ti2i_seedream5',
      EN: 'agent_ti2i_seedream5',
    },
    price: { credits: 55, priceTier: 'standard' },
    taxonomy: { primary: '图片生成', secondary: '文图生图' },
    selection: {
      recommendationScore: 7,
      scenarios: ['所有场景'],
      highlights: ['速度较快', '理解力一般，适合作为备选', '默认 2K 分辨率'],
      tags: ['seedream5_image', 'seedream5.0', 'reference_image'],
    },
    supports: { referenceImage: true, imageEdit: true },
    recommendedFor: ['higher realism image generation'],
  }),
  imageTask({
    id: 'image.seedream5_pro',
    key: 'seedream5-pro',
    label: 'Seedream 5.0 Pro image generation',
    taskCodeByRegion: {
      CN: 'agent_ti2i_seedream_50_pro',
      EN: 'agent_ti2i_seedream_50_pro',
    },
    price: { credits: 150, priceTier: 'standard' },
    taxonomy: { primary: '图片生成', secondary: '文图生图' },
    selection: {
      recommendationScore: 7,
      scenarios: ['所有场景'],
      highlights: ['字节最新图像创作模型', '限制宽松', '可作为image2备选'],
      tags: ['seedream5-pro', 'seedream 5.0 pro', 'seedream5 pro', 'seedream5pro_image', 'reference_image'],
    },
    supports: { referenceImage: true, imageEdit: true },
    recommendedFor: ['higher realism image generation'],
  }),
  imageTask({
    id: 'image.z_image',
    key: 'z-image',
    label: 'Z-Image fast text-to-image',
    taskCodeByRegion: {
      CN: 'agent_t2i_zimage',
      EN: 'agent_t2i_zimage',
    },
    resolution: '720p',
    price: { credits: 13, priceTier: 'standard' },
    taxonomy: { primary: '图片生成', secondary: '文生图' },
    selection: {
      recommendationScore: 9,
      scenarios: ['快速出图', '价格敏感', '审美好'],
      highlights: ['最快', '日常场景够用', '默认 720p 分辨率'],
      tags: ['z-image', 'low_cost', 'fast', 'text_only'],
    },
    inputDefaults: { width: 1280, height: 720 },
    supports: { referenceImage: false, imageEdit: false },
    recommendedFor: ['fast low-cost text-to-image'],
  }),
  videoTask({
    id: 'video.sd2_720p',
    key: 'sd2.0-720p',
    label: 'Seedance 2.0 reference video 720p',
    taskCodeByRegion: {
      CN: 'agent_r2v_sd2_volcengine_720p',
      EN: 'agent_r2v_sd2_volcengine_720p',
    },
    resolution: '720p',
    inputLocked: { resolution: '720p' },
    price: { credits: 250, priceTier: 'premium' },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['支持真人', '支持音画同出', '支持时长 4-15s', '真人参考图片/视频需先素材报白'],
      highlights: ['支持真人', '当前最好的视频生成模型', '理解力好', '一致性强', '真人参考素材必须先转为 Asset:// 再生成'],
      tags: ['seedance2.0', 'sota模型', '720p', 'reference_image', 'human', 'audio_video'],
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    supports: { referenceImage: true, assetMode: true, directUrlMode: true },
    assetPipeline: {
      mode: 'allowlist-asset',
      group: {
        taskCode: 'agent_sd2_volengine_asset_group_create',
        taskCodeByRegion: SD2_ASSET_GROUP_TASK_CODES,
        reuseScope: 'user',
        defaultName: 'shotfun-reference-assets',
      },
      asset: {
        taskCode: 'agent_sd2_volengine_asset_create',
        taskCodeByRegion: SD2_ASSET_CREATE_TASK_CODES,
        assetType: 'Image',
        refOutput: 'assetRef',
      },
    },
    recommendedFor: ['best 720p reference video generation with human subjects; use asset allowlisting for real-person image/video references before generation'],
  }),
  videoTask({
    id: 'video.sd2_720p_cheap',
    key: 'sd2.0-720p-cheap',
    label: 'Seedance 2.0 cheap reference video 720p',
    taskCodeByRegion: {
      CN: 'agent_r2v_seedance_20_cheap_cn',
      EN: 'agent_r2v_seedance_20_cheap_en',
    },
    resolution: '720p',
    inputLocked: { resolution: '720p' },
    price: { credits: 125, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['低成本 720p 视频生成', '支持真人', '支持音画同出', '支持时长 4-15s'],
      highlights: ['Seedance 2.0 Cheap 线路', '支持真人', '使用参考素材直链', '客户端无需素材报白'],
      tradeoffs: ['客户端不提供素材报白流程'],
      tags: ['seedance2.0', 'cheap', '720p', 'reference_image', 'human', 'audio_video', 'direct_url'],
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    supports: { referenceImage: true, assetMode: false, directUrlMode: true },
    recommendedFor: ['low-cost 720p reference video generation with direct reference URLs and no client-side asset allowlisting'],
  }),
  videoTask({
    id: 'video.sd2_mini_720p',
    key: 'sd2_mini_720p',
    label: 'Seedance 2.0 mini reference video 720p',
    taskCodeByRegion: {
      CN: 'agent_r2v_sd2_mini_volcengine_720p',
      EN: 'agent_r2v_sd2_mini_volcengine_720p',
    },
    resolution: '720p',
    inputLocked: { resolution: '720p' },
    price: { credits: 125, priceTier: 'premium' },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['支持真人', '支持音画同出', '支持时长 4-15s', '真人参考图片/视频需先素材报白'],
      highlights: ['支持真人', '兼顾质量和价格最均衡的视频生成模型', '理解力好', '一致性强', '真人参考素材必须先转为 Asset:// 再生成'],
      tags: ['seedance2.0-mini', '720p', 'reference_image', 'human', 'audio_video'],
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    supports: { referenceImage: true, assetMode: true, directUrlMode: true },
    assetPipeline: {
      mode: 'allowlist-asset',
      group: {
        taskCode: 'agent_sd2_volengine_asset_group_create',
        taskCodeByRegion: SD2_ASSET_GROUP_TASK_CODES,
        reuseScope: 'user',
        defaultName: 'shotfun-reference-assets',
      },
      asset: {
        taskCode: 'agent_sd2_volengine_asset_create',
        taskCodeByRegion: SD2_ASSET_CREATE_TASK_CODES,
        assetType: 'Image',
        refOutput: 'assetRef',
      },
    },
    recommendedFor: ['best value 720p reference video generation with human subjects; use asset allowlisting for real-person image/video references before generation'],
  }),
  videoTask({
    id: 'video.sd2_1080p',
    key: 'sd2.0-1080p',
    label: 'Seedance 2.0 reference video 1080p',
    taskCodeByRegion: {
      CN: 'agent_r2v_sd2_volcengine_1080p',
      EN: 'agent_r2v_sd2_volcengine_1080p',
    },
    resolution: '1080p',
    inputLocked: { resolution: '1080p' },
    price: { credits: 625, priceTier: 'premium' },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 9,
      scenarios: ['支持真人', '支持音画同出', '支持时长 4-15s', '真人参考图片/视频需先素材报白'],
      highlights: ['支持真人', '当前最好的视频生成模型', '理解力好', '一致性强', '真人参考素材必须先转为 Asset:// 再生成'],
      tags: ['seedance2.0', 'sota模型', '1080p', 'reference_image', 'human', 'audio_video'],
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    supports: { referenceImage: true, assetMode: true, directUrlMode: true },
    assetPipeline: {
      mode: 'allowlist-asset',
      group: {
        taskCode: 'agent_sd2_volengine_asset_group_create',
        taskCodeByRegion: SD2_ASSET_GROUP_TASK_CODES,
        reuseScope: 'user',
        defaultName: 'shotfun-reference-assets',
      },
      asset: {
        taskCode: 'agent_sd2_volengine_asset_create',
        taskCodeByRegion: SD2_ASSET_CREATE_TASK_CODES,
        assetType: 'Image',
        refOutput: 'assetRef',
      },
    },
    recommendedFor: ['best 1080p reference video generation with human subjects; use asset allowlisting for real-person image/video references before generation'],
  }),
  videoTask({
    id: 'video.sd2_1080p_cheap',
    key: 'sd2.0-1080p-cheap',
    label: 'Seedance 2.0 cheap reference video 1080p',
    taskCodeByRegion: {
      CN: 'agent_r2v_seedance_20_1080p_cheap_cn',
      EN: 'agent_r2v_seedance_20_1080p_cheap_en',
    },
    resolution: '1080p',
    inputLocked: { resolution: '1080p' },
    price: { credits: 175, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['低成本 1080p 视频生成', '支持真人', '支持音画同出', '支持时长 4-15s'],
      highlights: ['Seedance 2.0 1080P Cheap 线路', '支持真人', '使用参考素材直链', '客户端无需素材报白'],
      tradeoffs: ['客户端不提供素材报白流程'],
      tags: ['seedance2.0', 'cheap', '1080p', 'reference_image', 'human', 'audio_video', 'direct_url'],
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    supports: { referenceImage: true, assetMode: false, directUrlMode: true },
    recommendedFor: ['low-cost 1080p reference video generation with direct reference URLs and no client-side asset allowlisting'],
  }),
  videoTask({
    id: 'video.sd2_fast_720p',
    key: 'sd2.0-fast-720p',
    label: 'Seedance 2.0 fast reference video 720p',
    taskCodeByRegion: {
      CN: 'agent_r2v_sd2_fast_volcengine_720p',
      EN: 'agent_r2v_sd2_fast_volcengine_720p',
    },
    resolution: '720p',
    inputLocked: { resolution: '720p' },
    price: { credits: 200, priceTier: 'premium' },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['支持真人', '支持音画同出', '支持时长 4-15s', '真人参考图片/视频需先素材报白'],
      highlights: ['支持真人', '当前最好的视频生成模型', '理解力好', '一致性强', '真人参考素材必须先转为 Asset:// 再生成'],
      tags: ['seedance2.0-fast', '720p', 'reference_image', 'human', 'audio_video', 'fast'],
    },
    supports: { referenceImage: true, assetMode: true, directUrlMode: true },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    inputConstraints: {
      durationSeconds: { min: 4.5 },
    },
    assetPipeline: {
      mode: 'allowlist-asset',
      group: {
        taskCode: 'agent_sd2_volengine_asset_group_create',
        taskCodeByRegion: SD2_ASSET_GROUP_TASK_CODES,
        reuseScope: 'user',
        defaultName: 'shotfun-reference-assets',
      },
      asset: {
        taskCode: 'agent_sd2_volengine_asset_create',
        taskCodeByRegion: SD2_ASSET_CREATE_TASK_CODES,
        assetType: 'Image',
        refOutput: 'assetRef',
      },
    },
    recommendedFor: ['fast 720p reference video generation with human subjects; use asset allowlisting for real-person image/video references before generation'],
  }),
  videoTask({
    id: 'video.sd2_5_720p',
    key: 'sd2.5-720p',
    label: 'Seedance 2.5 reference video 720p',
    taskCodeByRegion: {
      CN: 'agent_r2v_seedance_25_volcengine_cn',
      EN: 'agent_r2v_seedance_25_volcengine_en',
    },
    resolution: '720p',
    inputLocked: { resolution: '720p' },
    price: { credits: 375, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '多模态参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['支持时长 4-30s', '最多 30 张参考图', '最多 10 个参考视频', '最多 10 个参考音频'],
      highlights: ['Seedance 2.5', '最长生成 30 秒', '支持大批量多模态参考素材'],
      tags: ['seedance2.5', '720p', 'reference_image', 'reference_video', 'reference_audio', 'audio_video'],
    },
    supports: {
      referenceImage: true,
      referenceVideo: true,
      referenceAudio: true,
      assetMode: true,
      directUrlMode: true,
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    inputConstraints: {
      durationSeconds: { min: 4, max: 30 },
      imageUrls: { maxItems: 30 },
      videoUrls: { maxItems: 10 },
      audioUrls: { maxItems: 10 },
    },
    mediaConstraints: {
      image: { maxFiles: 30 },
      video: { maxFiles: 10 },
      audio: { maxFiles: 10 },
    },
    assetPipeline: {
      mode: 'allowlist-asset',
      group: {
        taskCode: 'agent_sd2_volengine_asset_group_create',
        taskCodeByRegion: SD2_ASSET_GROUP_TASK_CODES,
        reuseScope: 'user',
        defaultName: 'shotfun-reference-assets',
      },
      asset: {
        taskCode: 'agent_sd2_volengine_asset_create',
        taskCodeByRegion: SD2_ASSET_CREATE_TASK_CODES,
        assetType: 'Image',
        refOutput: 'assetRef',
      },
    },
    recommendedFor: ['4-30 second 720p video generation with up to 30 image, 10 video, and 10 audio references'],
  }),
  videoTask({
    id: 'video.sd2_5_720p_cheap',
    key: 'sd2.5-720p-cheap',
    label: 'Seedance 2.5 cheap reference video 720p',
    taskCodeByRegion: {
      CN: 'agent_r2v_seedance_25_cheap_cn',
      EN: 'agent_r2v_seedance_25_cheap_en',
    },
    resolution: '720p',
    inputLocked: { resolution: '720p' },
    price: { credits: 175, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '多模态参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['低成本 720p 视频生成', '支持时长 4-30s', '最多 30 张参考图', '最多 10 个参考视频', '最多 10 个参考音频'],
      highlights: ['Seedance 2.5 Cheap 线路', '最长生成 30 秒', '支持大批量多模态参考素材直链', '客户端无需素材报白'],
      tradeoffs: ['客户端不提供素材报白流程'],
      tags: ['seedance2.5', 'cheap', '720p', 'reference_image', 'reference_video', 'reference_audio', 'audio_video', 'direct_url'],
    },
    supports: {
      referenceImage: true,
      referenceVideo: true,
      referenceAudio: true,
      assetMode: false,
      directUrlMode: true,
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    inputConstraints: {
      durationSeconds: { min: 4, max: 30 },
      imageUrls: { maxItems: 30 },
      videoUrls: { maxItems: 10 },
      audioUrls: { maxItems: 10 },
    },
    mediaConstraints: {
      image: { maxFiles: 30 },
      video: { maxFiles: 10 },
      audio: { maxFiles: 10 },
    },
    recommendedFor: ['low-cost 4-30 second 720p video generation with direct reference URLs and no client-side asset allowlisting'],
  }),
  videoTask({
    id: 'video.happy_horse_720p',
    key: 'happy-horse-720p',
    label: 'Happy Horse reference video 720p',
    taskCodeByRegion: {
      CN: 'agent_r2v_happy_horse_720p',
      EN: 'agent_r2v_happy_horse_720p',
    },
    resolution: '720P',
    // happy horse要求大写
    inputLocked: { resolution: '720P' },
    price: { credits: 180, priceTier: 'premium' },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 9,
      scenarios: ['支持真人', '支持音画同出', '支持时长 3-15s'],
      highlights: ['排第二的视频生成模型', '便宜', '画面精美'],
      tags: ['happy_horse', '720p', 'reference_image', 'human', 'audio_video'],
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    supports: { referenceImage: true, directUrlMode: true },
    recommendedFor: ['high-quality 720p reference video at lower cost'],
  }),
  videoTask({
    id: 'video.happy_horse_1080p',
    key: 'happy-horse-1080p',
    label: 'Happy Horse reference video 1080p',
    taskCodeByRegion: {
      CN: 'agent_r2v_happy_horse_1080p',
      EN: 'agent_r2v_happy_horse_1080p',
    },
    price: { credits: 320, priceTier: 'premium' },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 9,
      scenarios: ['支持真人', '支持音画同出', '支持时长 3-15s'],
      highlights: ['排第二的视频生成模型', '便宜', '画面精美'],
      tags: ['happy_horse', '1080p', 'reference_image', 'human', 'audio_video'],
    },
    inputDefaults: { generateAudio: true, durationSeconds: 4.5 },
    supports: { referenceImage: true, directUrlMode: true },
    recommendedFor: ['high-quality 1080p reference video at lower cost'],
  }),
  videoTask({
    id: 'video.kling_3_omni_720p',
    key: 'kling-3.0-omni-720p',
    label: 'Kling 3.0 Omni 720P',
    taskCodeByRegion: {
      CN: 'agent_r2v_kling_30_omni',
      EN: 'agent_r2v_kling_30_omni',
    },
    resolution: '720p',
    price: { credits: 250, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '参考生视频' },
    selection: {
      recommendationScore: 8,
      scenarios: ['参考图生视频', '复杂镜头叙事', '多模态指令', '支持时长 3-15.5s'],
      highlights: ['多模态指令理解', '复杂多场景转换', '角色视觉一致性', '默认 720p'],
      tradeoffs: ['当前仅接收图片 URL 引用', '模型标签与特点待产品确认'],
      tags: ['kling3.0', 'omni', '720p', 'reference_image', 'multimodal', 'file_infos'],
    },
    supports: { referenceImage: true, directUrlMode: true },
    inputFormat: 'image-file-infos',
    inputDefaults: { durationSeconds: 5 },
    inputConstraints: {
      durationSeconds: { min: 3, max: 15.5 },
    },
    recommendedFor: ['multimodal image-reference video generation with complex scene instructions'],
  }),

  videoTask({
    id: 'video.minimax_h3_768p',
    key: 'minimax-h3-768p',
    label: 'MiniMax H3 image/audio reference video 768p',
    taskCodeByRegion: {
      CN: 'agent_r2v_minimax_h3_cn',
      EN: 'agent_r2v_minimax_h3_en',
    },
    resolution: '768p',
    price: { credits: 165, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '多模态参考生视频' },
    selection: {
      recommendationScore: 5,
      scenarios: ['768p 视频生成', '生成时长 4-15s 整数', '图片/音频 URL 参考'],
      highlights: ['768p 分辨率', '支持图片/音频直链输入', '无需素材报白', '默认 768p'],
      tradeoffs: [
        '不支持参考视频输入',
        '音频不可单独输入，必须同时提供图片'
      ],
      tags: ['minimax', 'h3', '768p', 'reference_image', 'reference_audio', 'multimodal'],
    },
    supports: {
      referenceImage: true,
      referenceVideo: false,
      referenceAudio: true,
      assetMode: false,
      directUrlMode: true,
    },
    inputFormat: 'media-url-arrays',
    inputDefaults: { durationSeconds: 15 },
    inputLocked: { resolution: '768p' },
    inputConstraints: {
      durationSeconds: { min: 4, max: 15, integer: true },
      prompt: { maxLength: 7000 },
      imageUrls: { maxItems: 9 },
      videoUrls: { maxItems: 0 },
      audioUrls: { maxItems: 3 },
    },
    mediaConstraints: {
      maxFiles: 12,
      audioRequiresVisual: true,
      requestMaxBytes: 64 * 1024 * 1024,
      image: {
        maxFiles: 9,
        minDimension: 256,
        maxDimension: 5760,
        formats: ['JPG', 'JPEG', 'PNG', 'WEBP', 'HEIC', 'HEIF'],
        maxBytesPerFile: 30 * 1024 * 1024,
      },
      audio: {
        maxFiles: 3,
        minDurationSeconds: 2,
        maxDurationSeconds: 15,
        maxTotalDurationSeconds: 15,
        formats: ['WAV', 'MP3'],
        maxBytesPerFile: 15 * 1024 * 1024,
      },
    },
    recommendedFor: ['4-15 second integer-duration 768p video generation with direct image and audio URL inputs'],
  }),
  videoTask({
    id: 'video.minimax_h3_768p_cheap',
    key: 'minimax-h3-768p-cheap',
    label: 'MiniMax H3 cheap image/audio reference video 768p',
    taskCodeByRegion: {
      CN: 'agent_r2v_minimax_h3_nukoai_cn',
      EN: 'agent_r2v_minimax_h3_nukoai_en',
    },
    resolution: '768p',
    price: { credits: 50, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '多模态参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['低成本 768p 视频生成', '生成时长 4-15s 整数', '图片/音频 URL 参考'],
      highlights: ['MiniMax H3 NukoAI 线路', '768p 分辨率', '支持图片/音频直链输入', '无需素材报白'],
      tradeoffs: [
        '生成时长仅支持 4-15 秒整数',
        '不支持 Asset:// 素材报白引用',
        '不支持参考视频输入',
        '图片最多 9 张、音频最多 3 段，混合输入最多 12 个文件',
        '音频不可单独输入，必须同时提供图片',
        '图片边长 256-5760；单段音频 2-15s，总时长不超过 15s',
        '图片支持 JPG/JPEG/PNG/WEBP/HEIC/HEIF，音频支持 WAV/MP3',
        '图片/音频单文件分别不超过 30/15 MB，API 请求体不超过 64 MB，提示词不超过 7000 字符',
      ],
      tags: ['minimax', 'h3', '768p', 'nukoai', 'low_cost', 'reference_image', 'reference_audio', 'multimodal'],
    },
    supports: {
      referenceImage: true,
      referenceVideo: false,
      referenceAudio: true,
      assetMode: false,
      directUrlMode: true,
    },
    inputFormat: 'media-url-arrays',
    inputDefaults: { durationSeconds: 15 },
    inputLocked: { resolution: '768p' },
    inputConstraints: {
      durationSeconds: { min: 4, max: 15, integer: true },
      prompt: { maxLength: 7000 },
      imageUrls: { maxItems: 9 },
      videoUrls: { maxItems: 0 },
      audioUrls: { maxItems: 3 },
    },
    mediaConstraints: {
      maxFiles: 12,
      audioRequiresVisual: true,
      requestMaxBytes: 64 * 1024 * 1024,
      image: {
        maxFiles: 9,
        minDimension: 256,
        maxDimension: 5760,
        formats: ['JPG', 'JPEG', 'PNG', 'WEBP', 'HEIC', 'HEIF'],
        maxBytesPerFile: 30 * 1024 * 1024,
      },
      audio: {
        maxFiles: 3,
        minDurationSeconds: 2,
        maxDurationSeconds: 15,
        maxTotalDurationSeconds: 15,
        formats: ['WAV', 'MP3'],
        maxBytesPerFile: 15 * 1024 * 1024,
      },
    },
    recommendedFor: ['budget-oriented 4-15 second integer-duration 768p video generation with direct image and audio URL inputs'],
  }),
  videoTask({
    id: 'video.minimax_h3_2k',
    key: 'minimax-h3-2k',
    label: 'MiniMax H3 image/audio reference video 2K',
    taskCodeByRegion: {
      CN: 'agent_r2v_minimax_h3_2k_cn',
      EN: 'agent_r2v_minimax_h3_2k_en',
    },
    resolution: '2K',
    price: { credits: 250, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '多模态参考生视频' },
    selection: {
      recommendationScore: 5,
      scenarios: ['2K 视频生成', '生成时长 4-15s 整数', '图片/音频 URL 参考'],
      highlights: ['2K 分辨率', '支持图片/音频直链输入', '无需素材报白', '默认 2K'],
      tradeoffs: [
        '不支持参考视频输入',
        '音频不可单独输入，必须同时提供图片'
      ],
      tags: ['minimax', 'h3', '2k', 'reference_image', 'reference_audio', 'multimodal'],
    },
    supports: {
      referenceImage: true,
      referenceVideo: false,
      referenceAudio: true,
      assetMode: false,
      directUrlMode: true,
    },
    inputFormat: 'media-url-arrays',
    inputDefaults: { durationSeconds: 15 },
    inputLocked: { resolution: '2K' },
    inputConstraints: {
      durationSeconds: { min: 4, max: 15, integer: true },
      prompt: { maxLength: 7000 },
      imageUrls: { maxItems: 9 },
      videoUrls: { maxItems: 0 },
      audioUrls: { maxItems: 3 },
    },
    mediaConstraints: {
      maxFiles: 12,
      audioRequiresVisual: true,
      requestMaxBytes: 64 * 1024 * 1024,
      image: {
        maxFiles: 9,
        minDimension: 256,
        maxDimension: 5760,
        formats: ['JPG', 'JPEG', 'PNG', 'WEBP', 'HEIC', 'HEIF'],
        maxBytesPerFile: 30 * 1024 * 1024,
      },
      audio: {
        maxFiles: 3,
        minDurationSeconds: 2,
        maxDurationSeconds: 15,
        maxTotalDurationSeconds: 15,
        formats: ['WAV', 'MP3'],
        maxBytesPerFile: 15 * 1024 * 1024,
      },
    },
    recommendedFor: ['4-15 second integer-duration 2K video generation with direct image and audio URL inputs'],
  }),
  videoTask({
    id: 'video.minimax_h3_2k_cheap',
    key: 'minimax-h3-2k-cheap',
    label: 'MiniMax H3 cheap image/audio reference video 2K',
    taskCodeByRegion: {
      CN: 'agent_r2v_minimax_h3_cheap_2k_cn',
      EN: 'agent_r2v_minimax_h3_cheap_2k_en',
    },
    resolution: '2K',
    price: { credits: 85, priceTier: 'premium', verified: true },
    taxonomy: { primary: '视频生成', secondary: '多模态参考生视频' },
    selection: {
      recommendationScore: 10,
      scenarios: ['低成本 2K 视频生成', '生成时长 4-15s 整数', '图片/音频 URL 参考'],
      highlights: ['MiniMax H3 Cheap 线路', '2K 分辨率', '支持图片/音频直链输入', '无需素材报白'],
      tradeoffs: [
        '不支持参考视频输入',
        '音频不可单独输入，必须同时提供图片'
      ],
      tags: ['minimax', 'h3', '2k', 'low_cost', 'reference_image', 'reference_audio', 'multimodal'],
    },
    supports: {
      referenceImage: true,
      referenceVideo: false,
      referenceAudio: true,
      assetMode: false,
      directUrlMode: true,
    },
    inputFormat: 'media-url-arrays',
    inputDefaults: { durationSeconds: 15 },
    inputLocked: { resolution: '2K' },
    inputConstraints: {
      durationSeconds: { min: 4, max: 15, integer: true },
      prompt: { maxLength: 7000 },
      imageUrls: { maxItems: 9 },
      videoUrls: { maxItems: 0 },
      audioUrls: { maxItems: 3 },
    },
    mediaConstraints: {
      maxFiles: 12,
      audioRequiresVisual: true,
      requestMaxBytes: 64 * 1024 * 1024,
      image: {
        maxFiles: 9,
        minDimension: 256,
        maxDimension: 5760,
        formats: ['JPG', 'JPEG', 'PNG', 'WEBP', 'HEIC', 'HEIF'],
        maxBytesPerFile: 30 * 1024 * 1024,
      },
      audio: {
        maxFiles: 3,
        minDurationSeconds: 2,
        maxDurationSeconds: 15,
        maxTotalDurationSeconds: 15,
        formats: ['WAV', 'MP3'],
        maxBytesPerFile: 15 * 1024 * 1024,
      },
    },
    recommendedFor: ['budget-oriented 4-15 second integer-duration 2K video generation with direct image and audio URL inputs'],
  }),
  videoTask({
    id: 'video.wanx_3_0',
    key: 'wanx-3.0',
    label: 'Wanx 3.0 multimodal reference video',
    taskCodeByRegion: {
      CN: 'agent_r2v_bailian_wan_30_en',
      EN: 'agent_r2v_bailian_wan_30_cn',
    },
    price: {
      credits: 75,
      priceTier: 'premium',
      unit: 'per_second',
      display: '75积分/秒',
      verified: true,
    },
    taxonomy: { primary: '视频生成', secondary: '多模态参考生视频' },
    selection: {
      recommendationScore: 6,
      scenarios: ['万相 3.0 视频生成', '图片/视频/音频直链参考', '支持 aspectRatio 与 durationSeconds'],
      highlights: ['走标准多媒体 URL 数组入参', '无需素材报白', '支持图片/视频/音频参考输入'],
      tags: ['wanx3.0', 'wanx-3.0', 'reference_image', 'reference_video', 'reference_audio', 'multimodal'],
    },
    supports: {
      referenceImage: true,
      referenceVideo: true,
      referenceAudio: true,
      assetMode: false,
      directUrlMode: true,
    },
    inputFormat: 'media-url-arrays',
    inputDefaults: { durationSeconds: 5 },
    recommendedFor: ['multimodal video generation with direct image, video, and audio URL references'],
  }),

  videoAnalysisTask({
    id: 'video_analysis.gemini_3_5_flash',
    key: 'gemini-3.5-flash',
    label: 'Gemini 3.5 Flash video analysis',
    taskCodeByRegion: {
      CN: 'agent_video_analyze',
      EN: 'agent_video_analyze',
    },
    price: {
      credits: 150,
      priceTier: 'high',
      unit: 'per_10k_tokens',
      display: '150积分/万token',
      verified: true,
    },
    taxonomy: { primary: '视频分析', secondary: '视频分析' },
    selection: {
      recommendationScore: 10,
      scenarios: ['视频分析', 'video analyze', '理解单个视频内容并返回文本分析'],
      highlights: ['使用 prompt 和单个 videoUrls 输入分析视频', '返回 rawResponse.analysisText 文本'],
      tags: ['gemini', 'video', 'analyze', '视频分析'],
    },
    inputDefaults: { prompt: '分析视频' },
    supports: { videoUrls: true, singleVideo: true, textOutput: true },
    recommendedFor: ['video analysis from a single remote video URL'],
  }),

  // 音频生成任务
  audioTask({
    id: 'audio.seed_audio',
    key: 'seed-audio',
    label: 'Seed Audio 音频生成',
    taskCodeByRegion: {
      CN: 'agent_seed_audio_cn',
      EN: 'agent_seed_audio_cn',
    },
    price: SEED_AUDIO_PRICE,
    taxonomy: { primary: '音频生成', secondary: '多模态参考音频生成' },
    selection: {
      recommendationScore: 9,
      scenarios: ['文本生成音频', '参考图生成语音', '参考音频生成语音'],
      highlights: ['默认音频生成和参考音频生成模型', '支持文本、图片和音频参考输入', '单任务直接返回 MP3 音频'],
      tradeoffs: ['生成时长边界待后端配置确认；长稿先分段并确认目标时长'],
      tags: ['audio', 'seed_audio', 'default', 'text_to_audio', 'reference_image', 'reference_audio', 'multimodal'],
    },
    supports: {
      textPrompt: true,
      referenceImage: true,
      referenceAudio: true,
      directUrlMode: true,
    },
    inputDefaults: { durationSeconds: 5 },
    recommendedFor: ['standalone multimodal audio generation from text, image, or audio references'],
  }),
  audioTask({
    id: 'audio.tts_single_voice',
    key: 'single',
    label: 'single text-to-speech generation',
    taskCodeByRegion: {
      CN: 'agent_tts_minimax',
      EN: 'agent_tts_minimax',
    },
    price: AUDIO_TTS_PRICE,
    taxonomy: { primary: '音频生成', secondary: 'single text-to-speech generation' },
    selection: {
      recommendationScore: 7,
      scenarios: ['单段文本转语音'],
      highlights: ['使用已选音色生成单条语音'],
      tradeoffs: ['仅在明确指定目录音色或选择 single 时使用；默认生成用 Seed Audio'],
      tags: ['audio', 'tts', 'minimax'],
    },
    recommendedFor: ['single text-to-speech generation'],
  }),
  audioTask({
    id: 'audio.voice_clone',
    key: 'clone',
    label: 'voice clone then text-to-speech generation',
    taskCodeByRegion: {
      CN: 'agent_tts_clone',
      EN: 'agent_tts_clone',
    },
    price: PRICE_UNKNOWN,
    taxonomy: { primary: '音频生成', secondary: '声音克隆 + TTS' },
    selection: {
      recommendationScore: 8,
      scenarios: ['clone a voice from audio URL and generate speech'],
      highlights: ['先克隆音色，再用克隆 voiceId 合成目标文本'],
      tags: ['audio', 'voice_clone'],
    },
    recommendedFor: ['voice cloning text-to-speech generation'],
  }),
  audioTask({
    id: 'audio.voice_clone_direct',
    key: 'clone-direct',
    label: 'one-step voice clone and text-to-speech generation',
    taskCodeByRegion: {
      CN: 'agent_voice_clone_generate',
      EN: 'agent_voice_clone_generate',
    },
    price: AUDIO_CLONE_DIRECT_PRICE,
    taxonomy: { primary: '音频生成', secondary: '声音克隆直生成' },
    inputDefaults: { model: 'cosyvoice-v3-plus' },
    selection: {
      recommendationScore: 8,
      scenarios: ['克隆音色并直接生成语音'],
      highlights: ['单次提交，由后端完成临时音色克隆和语音合成', '显式 clone-direct 模式的默认子模型 cosyvoice-v3-plus'],
      tradeoffs: ['仅在明确选择旧克隆服务时使用；默认参考音频生成用 Seed Audio'],
      tags: ['audio', 'voice_clone', 'clone_direct', 'qwen_cosyvoice'],
    },
    recommendedFor: ['one-step voice cloning text-to-speech generation'],
  }),
  audioTask({
    id: 'audio.tts_voice_preview',
    key: 'preview',
    label: 'voice preview',
    taskCodeByRegion: {
      CN: 'agent_tts_minimax',
      EN: 'agent_tts_minimax',
    },
    price: AUDIO_TTS_PRICE,
    taxonomy: { primary: '音频生成', secondary: 'voice preview' },
    selection: {
      recommendationScore: 7,
      scenarios: ['音色试听', '生成短预览'],
      highlights: ['低成本确认音色是否合适'],
      tradeoffs: ['不适合长文本正式成片'],
      tags: ['audio', 'preview', 'tts', 'minimax'],
    },
    recommendedFor: ['voice preview before full narration synthesis'],
  }),
  audioTask({
    id: 'audio.tts_voice_list',
    key: 'list',
    label: 'available voice list',
    taskCodeByRegion: {
      CN: 'agent_tts_minimax',
      EN: 'agent_tts_minimax',
    },
    price: AUDIO_TTS_PRICE,
    taxonomy: { primary: '音频生成', secondary: 'available voice list' },
    selection: {
      recommendationScore: 7,
      scenarios: ['查询可用音色列表'],
      highlights: ['获取后续 TTS 可用的 voice 信息'],
      tradeoffs: ['只做音色发现，不生成最终音频'],
      tags: ['audio', 'list', 'tts', 'minimax'],
    },
    recommendedFor: ['listing available voices before selecting a narrator'],
  }),
  audioTask({
    id: 'audio.tts_script_task',
    key: 'task',
    label: 'script task voice generation',
    taskCodeByRegion: {
      CN: 'agent_tts_minimax',
      EN: 'agent_tts_minimax',
    },
    price: AUDIO_TTS_PRICE,
    taxonomy: { primary: '音频生成', secondary: 'script task voice generation' },
    selection: {
      recommendationScore: 7,
      scenarios: ['脚本级语音生成任务'],
      highlights: ['面向脚本/分镜流程的语音生成'],
      tradeoffs: ['适合流程化生成，不是简单试听'],
      tags: ['audio', 'task', 'tts', 'minimax'],
    },
    recommendedFor: ['script-level voice generation tasks'],
  }),

  videoProcessTask({
    id: 'video_process.subtitle_remove',
    key: 'subtitle-remove',
    taskCodeByRegion: {
      CN: 'ai_smart_erase',
      EN: 'ai_smart_erase',
    },
    taxonomy: { primary: '视频处理', secondary: '字幕擦除' },
  }),

  subtitleTask({
    id: 'subtitle.agent_asr_bailian_transcription_v2',
    key: 'asr-cn',
    label: 'Bailian Chinese video speech transcription',
    taskCodeByRegion: {
      CN: 'agent_asr_bailian_transcription_v2',
      EN: 'agent_asr_bailian_transcription_v2',
    },
    price: {
      credits: 3,
      priceTier: 'standard',
      unit: 'per_second',
      display: '3 credits/秒',
      verified: true,
    },
    taxonomy: { primary: '字幕生成', secondary: '中文视频语音识别' },
    selection: {
      recommendationScore: 8,
      scenarios: ['中文视频语音识别', '视频转写', 'ASR JSON'],
      highlights: ['从单个视频 URL 生成中文语音识别 JSON', '入参使用 audioUrls 数组且只允许一个音频'],
      tags: ['subtitle', 'asr', 'bailian', 'chinese'],
    },
    recommendedFor: ['Chinese ASR transcription from one video URL'],
  }),
  subtitleTask({
    id: 'subtitle.agent_llm_srt',
    key: 'srt-cn',
    label: 'Chinese SRT generation from ASR JSON and storyboard',
    taskCodeByRegion: {
      CN: 'agent_llm_srt',
      EN: 'agent_llm_srt',
    },
    price: { credits: 0, priceTier: 'standard', verified: true },
    taxonomy: { primary: '字幕生成', secondary: '中文 SRT 生成' },
    selection: {
      recommendationScore: 8,
      scenarios: ['中文 SRT 生成', 'ASR JSON 对齐分镜', '字幕文本生成'],
      highlights: ['结合 ASR JSON 与分镜内容生成中文 SRT', '返回 content 字段作为字幕文件内容'],
      tags: ['subtitle', 'srt', 'llm', 'chinese'],
    },
    recommendedFor: ['Chinese SRT generation from ASR JSON and storyboard'],
  }),

  assetTask({
    id: 'asset.group_create',
    key: 'group-create',
    taskCodeByRegion: SD2_ASSET_GROUP_TASK_CODES,
    price: { credits: 1, priceTier: 'standard', unit: 'per_item', verified: true },
  }),
  assetTask({
    id: 'asset.create',
    key: 'create',
    taskCodeByRegion: SD2_ASSET_CREATE_TASK_CODES,
    price: { credits: 1, priceTier: 'standard', unit: 'per_item', verified: true },
  }),
])

const BY_ID = new Map(TASK_DEFINITIONS.map((task) => [task.id, task]))
const BY_CATEGORY_AND_KEY = new Map(TASK_DEFINITIONS.map((task) => [`${task.category}:${task.key}`, task]))

/**
 * 按稳定 registry id 获取任务定义。
 */
export function getTaskDefinition(id) {
  const task = BY_ID.get(id)
  if (!task) throw new Error(`Unknown ShotFun registry id: ${id}`)
  return clone(task)
}

/**
 * 列出任务定义，可按 capability 或 category 做轻量筛选。
 */
export function listTaskDefinitions(filters = {}) {
  return TASK_DEFINITIONS.filter((task) => {
    if (filters.capability && task.capability !== filters.capability) return false
    if (filters.category && task.category !== filters.category) return false
    return true
  }).map(clone)
}

/**
 * 将 CLI 使用的 category + preset key 解析为完整任务定义。
 */
export function resolveTaskPreset(category, key, options = {}) {
  const resolvedKey = category === 'audio' && key === 'seed_audio' ? 'seed-audio' : key
  const task = BY_CATEGORY_AND_KEY.get(`${category}:${resolvedKey}`)
  if (!task) throw new Error(`Unknown ShotFun ${category} preset: ${key}`)
  return resolveTaskCodeByRegion(clone(task), options.region)
}

function resolveTaskCodeByRegion(task, region) {
  const hasRegionalAssetPipeline = ['group', 'asset'].some(
    (part) => task.assetPipeline?.[part]?.taskCodeByRegion,
  )
  if (
    (!task.taskCodeByRegion && !hasRegionalAssetPipeline) ||
    region === undefined ||
    region === null ||
    region === ''
  ) {
    return task
  }

  const normalizedRegion = String(region).trim().toUpperCase()
  if (normalizedRegion !== 'CN' && normalizedRegion !== 'EN') {
    throw new Error(`Unsupported ShotFun member region: ${normalizedRegion || '(empty)'}`)
  }

  if (task.taskCodeByRegion) {
    task.taskCode = resolveRegionalTaskCode(
      task.taskCodeByRegion,
      normalizedRegion,
      `ShotFun model ${task.key}`,
    )
  }
  for (const [part, label] of [
    ['group', 'asset group'],
    ['asset', 'asset creation'],
  ]) {
    const pipelinePart = task.assetPipeline?.[part]
    if (!pipelinePart?.taskCodeByRegion) continue
    pipelinePart.taskCode = resolveRegionalTaskCode(
      pipelinePart.taskCodeByRegion,
      normalizedRegion,
      `ShotFun model ${task.key} ${label}`,
    )
  }
  task.region = normalizedRegion
  return task
}

function resolveRegionalTaskCode(taskCodeByRegion, region, label) {
  const taskCode = String(taskCodeByRegion[region] || '').trim()
  if (!taskCode) {
    throw new Error(`${label} has no taskCode configured for member region ${region}.`)
  }
  return taskCode
}

/**
 * 为旧版 service 生成 `model -> taskCode` 兼容映射。
 */
export function createLegacyModelMap(category) {
  return Object.fromEntries(
    listTaskDefinitions({ category }).map((task) => [
      task.key,
      {
        // key：保留模型别名，便于 service 在错误信息中指出具体模型。
        key: task.key,
        // taskCode：旧 service 仍从这里取后端任务编码。
        taskCode: task.taskCode,
        // assetPipeline：参考图资产模式的资产组复用和资产创建流程配置。
        assetPipeline: task.assetPipeline,
        // resolution：模型默认分辨率，service 未指定时可直接采用。
        resolution: task.defaults.resolution,
        // durationSeconds：模型固定或推荐时长，service 用于默认值和固定时长校验。
        durationSeconds: task.defaults.durationSeconds,
        // inputDefaults：透传 task 级默认入参，提交前由 applyTaskInputRules 合并。
        inputDefaults: task.inputDefaults,
        // inputLocked：透传 task 级固化入参，用户不能覆盖。
        inputLocked: task.inputLocked,
        // inputConstraints：透传 task 级入参约束，提交前统一校验。
        inputConstraints: task.inputConstraints,
        // supports：能力约束，如是否支持参考图、素材模式、直接 URL。
        supports: task.supports,
        // inputFormat：特殊后端任务的 inputParams 适配格式。
        inputFormat: task.inputFormat,
      },
    ]),
  )
}

/**
 * 为音频等简单能力生成 `kind -> taskCode` 兼容映射。
 */
export function createLegacyTaskMap(category) {
  return Object.fromEntries(listTaskDefinitions({ category }).map((task) => [task.key, task.taskCode]))
}

/**
 * 将注册表中定义的 inputParams 默认值和约束应用到最终请求参数。
 *
 * 合并优先级：task 默认值 < service/CLI 构造出的实际入参 < task 固化值。
 */
export function applyTaskInputRules(task, inputParams = {}) {
  const locked = task.inputLocked || {}

  for (const [name, lockedValue] of Object.entries(locked)) {
    const userValue = inputParams[name]
    if (userValue !== undefined && userValue !== lockedValue) {
      throw new Error(`${task.key}.${name} is fixed to ${lockedValue}. Do not pass ${name}.`)
    }
  }

  const merged = {
    ...(task.inputDefaults || {}),
    ...inputParams,
    ...locked,
  }

  for (const [name, rule] of Object.entries(task.inputConstraints || {})) {
    validateInputConstraint(task, name, merged[name], rule)
  }

  return merged
}

function imageTask(task) {
  return buildTask({
    category: 'image',
    capability: 'text-to-image',
    docs: 'references/model-catalog.md#图片生成',
    ...task,
  })
}

function videoTask(task) {
  return buildTask({
    category: 'video',
    capability: 'image-to-video',
    docs: 'references/model-catalog.md#视频生成图生视频',
    supports: { referenceImage: true, assetMode: false, directUrlMode: false, ...task.supports },
    ...task,
    price: { ...task.price, unit: 'per_second' },
  })
}

function audioTask(task) {
  return buildTask({
    category: 'audio',
    capability: 'audio-generation',
    docs: 'references/model-catalog.md#音频--tts',
    ...task,
  })
}

function videoProcessTask(task) {
  return buildTask({
    label: `${task.key} video processing`,
    category: 'video-process',
    capability: 'video-processing',
    docs: 'references/model-catalog.md#视频处理',
    price: { credits: 2, priceTier: 'standard' },
    taxonomy: { primary: '视频处理', secondary: '视频后处理' },
    selection: {
      recommendationScore: 7,
      scenarios: [`${task.key} video processing`],
      highlights: ['视频后处理能力'],
      tags: ['video_process'],
    },
    recommendedFor: [`${task.key} video processing`],
    ...task,
  })
}

function videoAnalysisTask(task) {
  return buildTask({
    label: `${task.key} video analysis`,
    category: 'video-analysis',
    capability: 'video-analysis',
    docs: 'references/model-catalog.md#video-analysis',
    price: PRICE_UNKNOWN,
    taxonomy: { primary: '视频分析', secondary: task.key },
    selection: {
      recommendationScore: 7,
      scenarios: [`${task.key} video analysis`],
      highlights: ['Video analysis text output'],
      tags: ['video', 'analysis'],
    },
    recommendedFor: [`${task.key} video analysis`],
    ...task,
  })
}

function subtitleTask(task) {
  return buildTask({
    label: `${task.key} subtitle task`,
    category: 'subtitle',
    capability: 'subtitle-generation',
    docs: 'references/model-catalog.md#字幕生成',
    price: PRICE_UNKNOWN,
    taxonomy: { primary: '字幕生成', secondary: task.key },
    selection: {
      recommendationScore: 7,
      scenarios: [`${task.key} subtitle generation`],
      highlights: ['字幕生成能力'],
      tags: ['subtitle'],
    },
    recommendedFor: [`${task.key} subtitle generation`],
    ...task,
  })
}

function assetTask(task) {
  return buildTask({
    label: `${task.key} asset task`,
    category: 'asset',
    capability: 'project',
    docs: 'references/model-catalog.md#项目素材',
    price: { credits: 0, priceTier: 'free' },
    taxonomy: { primary: '素材管理', secondary: task.key === 'group-create' ? '素材组创建' : '素材创建' },
    selection: {
      recommendationScore: 6,
      scenarios: [`${task.key} asset management`],
      highlights: ['项目素材管理'],
      tags: ['asset'],
    },
    recommendedFor: [`${task.key} asset management`],
    ...task,
  })
}

/**
 * 组装不可变任务定义，保证外部读取后不能意外修改注册表。
 */
function buildTask({
  // id：注册表内部稳定标识，不应随后端 taskCode 调整而轻易变化。
  id,
  // key：CLI 和 service 的用户侧短别名。
  key,
  // label：人类可读标题，用于文档和日志。
  label,
  // category：模型/任务大类，驱动列表筛选和 capability schema 枚举派生。
  category,
  // capability：服务能力标识，对应 capability-schema.js 中的 capability id。
  capability,
  // taskCode：后端 OpenAPI 实际接收的任务编码。
  taskCode,
  // taskCodeByRegion：模型 key 保持稳定时，按会员业务区域切换实际 taskCode。
  taskCodeByRegion = undefined,
  // docs：该任务在 model-catalog 中的文档锚点。
  docs,
  // resolution：模型默认分辨率；未配置表示由调用方或后端决定。
  resolution = undefined,
  // durationSeconds：模型固定或推荐时长；未配置时 service 可使用自身默认。
  durationSeconds = undefined,
  // assetPipeline：素材模式依赖的资产组复用/创建资产流程配置。
  assetPipeline = undefined,
  // price：成本元数据，供选择器、catalog 和工作流成本估算使用。
  price = {},
  // priceTier：成本分层；默认沿用 price.priceTier，否则标记为未验证。
  priceTier = price.priceTier || PRICE_UNKNOWN.priceTier,
  // taxonomy：业务分类展示字段，不影响提交请求。
  taxonomy = {},
  // selection：模型选择元数据，包含推荐分、适用场景、亮点和标签。
  selection = {},
  // supports：模型能力约束，service 依此做前置阻断。
  supports = {},
  // inputDefaults：task 级 inputParams 默认值，会在 service 构造参数后补齐。
  inputDefaults = {},
  // inputLocked：task 级 inputParams 固化值，会在 service 构造参数后强制覆盖。
  inputLocked = {},
  // inputConstraints：task 级 inputParams 约束，提交前统一校验。
  inputConstraints = {},
  // mediaConstraints：模型级媒体数量、尺寸、格式、时长和文件大小约束。
  mediaConstraints = undefined,
  // inputFormat：后端任务的 inputParams 结构；默认走标准视频参数。
  inputFormat = 'standard',
  // recommendedFor：推荐用途列表，也作为 selection.scenarios 的兜底值。
  recommendedFor = [],
}) {
  const normalizedTaskCodeByRegion = taskCodeByRegion
    ? Object.fromEntries(
        Object.entries(taskCodeByRegion)
          .map(([region, regionalTaskCode]) => [
            String(region).trim().toUpperCase(),
            String(regionalTaskCode || '').trim(),
          ])
          .filter(([, regionalTaskCode]) => regionalTaskCode),
      )
    : undefined
  const defaultTaskCode = String(taskCode || normalizedTaskCodeByRegion?.CN || '').trim()
  if (!defaultTaskCode) {
    throw new Error(`ShotFun task ${id || key} is missing taskCode.`)
  }
  const credits = Number(price.credits ?? price.pricePerCall ?? PRICE_UNKNOWN.credits)
  return Object.freeze({
    // id：对外读取和 workflow 持久化使用的稳定 registry ID。
    id,
    // key：CLI/service 使用的模型或任务短别名。
    key,
    // label：catalog 和调试输出中的可读名称。
    label,
    // category：任务大类，如 image / video / text。
    category,
    // capability：该任务归属的原子能力。
    capability,
    // taskCode：提交给 ShotFun OpenAPI 的后端任务编码。
    taskCode: defaultTaskCode,
    // taskCodeByRegion：每个注册任务显式提供 CN/EN；未配置区域必须显式失败，不能跨区回退。
    taskCodeByRegion: normalizedTaskCodeByRegion ? Object.freeze({ ...normalizedTaskCodeByRegion }) : undefined,
    // assetPipeline：素材报白模式流程配置；普通任务为 undefined。
    assetPipeline: assetPipeline ? freezeNested(assetPipeline) : undefined,
    // price：规范化后的成本对象，保证 credits 与 pricePerCall 同步。
    price: Object.freeze({
      ...PRICE_UNKNOWN,
      ...price,
      credits,
      pricePerCall: credits,
      priceTier,
    }),
    // taxonomy：展示分类，缺省时回落到 category / label。
    taxonomy: Object.freeze({
      primary: taxonomy.primary || category,
      secondary: taxonomy.secondary || label,
    }),
    // selection：AI 模型选择所需的排序、场景和标签信息。
    selection: Object.freeze({
      recommendationScore: clampScore(selection.recommendationScore ?? 5),
      scenarios: Object.freeze([...(selection.scenarios || recommendedFor)]),
      highlights: Object.freeze([...(selection.highlights || [])]),
      tradeoffs: Object.freeze([...(selection.tradeoffs || [])]),
      tags: Object.freeze([...(selection.tags || [])]),
      qualityTier: selection.qualityTier,
      speedTier: selection.speedTier,
    }),
    // supports：能力布尔开关，供 service 判断输入是否可被该任务处理。
    supports: Object.freeze({ ...supports }),
    // defaults：模型规格默认值，不直接等同于最终 inputParams。
    defaults: Object.freeze({ resolution, durationSeconds }),
    // inputDefaults：最终 inputParams 默认值，低优先级合并。
    inputDefaults: Object.freeze({ ...inputDefaults }),
    // inputLocked：最终 inputParams 固化值，用户入参不能覆盖。
    inputLocked: Object.freeze({ ...inputLocked }),
    // inputConstraints：最终 inputParams 约束，支持 min/max/enumValues 等规则。
    inputConstraints: freezeNested(inputConstraints),
    // mediaConstraints：媒体输入限制元数据，供 service 校验和 catalog/调用方读取。
    mediaConstraints: mediaConstraints ? freezeNested(mediaConstraints) : undefined,
    // inputFormat：service 用它选择标准参数或模型专用参数适配器。
    inputFormat,
    // recommendedFor：面向人类和 catalog 的推荐用途。
    recommendedFor: Object.freeze([...recommendedFor]),
    // docs：对应文档锚点，便于 catalog 和错误排查跳转。
    docs,
    // registryVersion：记录定义来源版本，workflow 恢复时用于检测漂移。
    registryVersion: REGISTRY_VERSION,
  })
}

function validateInputConstraint(task, name, value, rule) {
  if (value === undefined || value === null || value === '') return

  if (rule.min !== undefined) {
    const numberValue = Number(value)
    const ok = rule.exclusiveMin ? numberValue > rule.min : numberValue >= rule.min
    if (!Number.isFinite(numberValue) || !ok) {
      throw new Error(`${task.key}.${name} must be ${rule.exclusiveMin ? '>' : '>='} ${rule.min}.`)
    }
  }

  if (rule.max !== undefined) {
    const numberValue = Number(value)
    const ok = rule.exclusiveMax ? numberValue < rule.max : numberValue <= rule.max
    if (!Number.isFinite(numberValue) || !ok) {
      throw new Error(`${task.key}.${name} must be ${rule.exclusiveMax ? '<' : '<='} ${rule.max}.`)
    }
  }

  if (rule.enumValues && !rule.enumValues.includes(value)) {
    throw new Error(`${task.key}.${name} must be one of: ${rule.enumValues.join(', ')}.`)
  }

  if (rule.integer) {
    const numberValue = Number(value)
    if (!Number.isInteger(numberValue)) {
      throw new Error(`${task.key}.${name} must be an integer.`)
    }
  }

  if (rule.maxLength !== undefined) {
    const length = Array.from(String(value)).length
    if (length > rule.maxLength) {
      throw new Error(`${task.key}.${name} must contain at most ${rule.maxLength} characters; got ${length}.`)
    }
  }

  if (rule.maxItems !== undefined) {
    if (!Array.isArray(value) || value.length > rule.maxItems) {
      const length = Array.isArray(value) ? value.length : 'non-array'
      throw new Error(`${task.key}.${name} must contain at most ${rule.maxItems} items; got ${length}.`)
    }
  }
}

function freezeNested(value = {}) {
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.freeze({ ...entry }) : entry])))
}

function clampScore(value) {
  const score = Number(value)
  if (!Number.isFinite(score)) return 5
  return Math.min(10, Math.max(1, score))
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}
