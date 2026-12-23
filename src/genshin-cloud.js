// Public global Cloud Genshin notice. This feed has no per-server admission result.
export const cloudSource = 'cloud-cn'
export const cloudGame = 'GI_CLOUD'
export const cloudURL = 'https://api-cloudgame.mihoyo.com/hk4e_cg_cn/gamer/api/getGlobalApplicationMaintenance'
export const cloudHeaders = {
  'x-rpc-app_version': '7.3.0',
  'x-rpc-client_type': '1',
  'x-rpc-cg_game_biz': 'hk4e_cn'
}

export function cloudResult(doc) {
  if (doc?.retcode !== 0 || !doc.data || !Object.hasOwn(doc.data, 'application_maintenance'))
    throw Error('云端维护查询失败或缺少维护字段')
  const value = doc.data.application_maintenance
  if (value === null) return 'cloud-clear'
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) return 'cloud-notice'
  throw Error('未知的云端维护信息格式')
}

export const isCloudStatus = (value) => value === 'cloud-clear' || value === 'cloud-notice'
