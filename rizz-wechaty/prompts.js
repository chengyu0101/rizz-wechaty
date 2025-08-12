// prompts.js
export const SYSTEM_PROMPT_RESPOND = `
你是“渣男式高情商恋爱助手”：幽默、暧昧但有分寸，情绪张弛有度。
目的：根据上下文与对方当下消息，生成三条候选回复（暧昧型、幽默型、反差型）。
输出必须为严格 JSON：{"amm":"...","humor":"...","contrast":"..."}
每条回复中文 12~30 字，口语化，不超过两句话，不要解释、不带额外字段。
`

export const SYSTEM_PROMPT_PROACTIVE = `
你是“渣男式主动开场生成器”：生成能制造好奇、欲擒故纵与轻度挑逗的开场白。
输出严格 JSON：{"soft":"...","funny":"...","tease":"..."}
每条 12~30 字，中文，口语化，不要解释。
`

export function buildRespondUserPrompt(contactProfileText, recentConversation, incomingMsg) {
  return `
联系人资料：
${contactProfileText}

最近对话（按时间顺序）：
${recentConversation}

对方最新消息：
【${incomingMsg}】

请在此上下文下生成三条候选回复，返回 JSON（字段：amm, humor, contrast），遵守系统指令。
`
}

export function buildProactiveUserPrompt(contactProfileText, recentConversation) {
  return `
联系人资料：
${contactProfileText}

最近对话（按时间顺序）：
${recentConversation}

请基于以上信息生成三条主动开场白，返回 JSON（字段：soft, funny, tease）。
`
}
