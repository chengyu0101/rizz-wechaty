// index.js
import 'dotenv/config'
import { WechatyBuilder } from 'wechaty'
import OpenAI from 'openai'
import schedule from 'node-schedule'
import PQueue from 'p-queue'
import db, { upsertContact, getContact, addMessage, getRecentMessages, listContacts, setMeta, getMeta } from './db.js'
import { SYSTEM_PROMPT_RESPOND, SYSTEM_PROMPT_PROACTIVE, buildRespondUserPrompt, buildProactiveUserPrompt } from './prompts.js'
import fs from 'fs'

const OPENAI_API_KEY = process.env.OPENAI_API_KEY
if (!OPENAI_API_KEY) { console.error('请设置 OPENAI_API_KEY'); process.exit(1) }
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o'
const ADMIN_NAME = process.env.ADMIN_NAME || '雨哥'
const PROACTIVE_INTERVAL_HOURS = Number(process.env.PROACTIVE_INTERVAL_HOURS || 24)
const AUTO_SEND_PROACTIVE = (process.env.AUTO_SEND_PROACTIVE === 'true')
const MAX_CONTEXT_MESSAGES = Number(process.env.MAX_CONTEXT_MESSAGES || 20)

const openai = new OpenAI({ apiKey: OPENAI_API_KEY })
const queue = new PQueue({ concurrency: 1 }) // 串行调用 LLM，避免突发并发浪费

const bot = WechatyBuilder.build({
  name: 'rizz-wechaty',
  puppet: process.env.WECHATY_PUPPET
})

let ADMIN_CONTACT = null

// LLM 调用，要求模型返回 JSON（严格）
async function llmGenerateJSON(system, user) {
  // 串行队列调用
  return queue.add(async () => {
    try {
      const resp = await openai.chat.completions.create({
        model: OPENAI_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        temperature: 0.8,
        max_tokens: 300
      })
      const txt = resp.choices?.[0]?.message?.content?.trim()
      // 解析出第一个 JSON 对象
      const first = txt.indexOf('{')
      const last = txt.lastIndexOf('}')
      const jsonText = (first>=0 && last>first) ? txt.slice(first, last+1) : txt
      const obj = JSON.parse(jsonText)
      return obj
    } catch (e) {
      console.error('LLM err:', e)
      throw e
    }
  })
}

function profileToText(profile) {
  if (!profile) return ''
  const parts = []
  if (profile.name) parts.push(`名字: ${profile.name}`)
  if (profile.birthday) parts.push(`生日: ${profile.birthday}`)
  if (profile.likes && profile.likes.length) parts.push(`喜欢: ${profile.likes.join(',')}`)
  if (profile.dislikes && profile.dislikes.length) parts.push(`不喜欢: ${profile.dislikes.join(',')}`)
  if (profile.tags && profile.tags.length) parts.push(`标签: ${profile.tags.join(',')}`)
  return parts.join('；')
}

function recentConvToText(recent) {
  // recent: [{role,content,ts}, ...] in chronological order
  return recent.map(m => {
    const who = m.role === 'girl' ? '她' : (m.role === 'you' ? '你' : '机器人')
    const t = new Date(m.ts).toLocaleString()
    return `${t} ${who}: ${m.content}`
  }).join('\n')
}

/* ---------------- 管理命令（在 ADMIN 聊天窗口） ---------------- */
async function handleAdminCommand(text, msg) {
  const parts = text.trim().split(/\s+/)
  const cmd = parts[0]?.toLowerCase()
  if (!cmd) return
  if (cmd === 'addtarget' && parts[1]) {
    const name = parts.slice(1).join(' ')
    const contact = await bot.Contact.find({ name }).catch(()=>null)
    if (!contact) { await msg.say(`未找到联系人 "${name}"`); return }
    upsertContact(contact.id, contact.name(), {})
    setMeta('targets', JSON.stringify([...(JSON.parse(getMeta('targets')||'[]')), contact.id]))
    await msg.say(`已将 ${contact.name()} 加入目标名单`)
    return
  }
  if (cmd === 'listtargets') {
    const targets = JSON.parse(getMeta('targets')||'[]')
    if (targets.length===0) { await msg.say('目标列表为空'); return }
    const lines = []
    for (const id of targets) {
      const c = await bot.Contact.find({ id }).catch(()=>null)
      lines.push(`${c ? c.name() : id}`)
    }
    await msg.say('目标名单：\n' + lines.join('\n'))
    return
  }
  if (cmd === 'force-proactive' && parts[1]) {
    const name = parts.slice(1).join(' ')
    const contact = await bot.Contact.find({ name }).catch(()=>null)
    if (!contact) { await msg.say(`未找到联系人 "${name}"`); return }
    const obj = await generateProactive(contact)
    // 保存 pending
    setMeta(`pending_${contact.id}`, JSON.stringify({ proactive: obj }))
    await msg.say(`为 ${contact.name()} 生成主动开场（审批）：\nsoft: ${obj.soft}\nfunny: ${obj.funny}\ntease: ${obj.tease}\n发送：sendpro ${contact.name()} <soft|funny|tease>`)
    return
  }
  if (cmd === 'sendpro' && parts[1] && parts[2]) {
    const name = parts[1]
    const which = parts[2]
    const contact = await bot.Contact.find({ name }).catch(()=>null)
    if (!contact) { await msg.say(`未找到联系人 "${name}"`); return }
    const pendingRaw = getMeta(`pending_${contact.id}`) || null
    if (!pendingRaw) { await msg.say('没有待发送主动开场'); return }
    const pending = JSON.parse(pendingRaw)
    const txt = pending.proactive[which] || pending.proactive.soft
    await contact.say(txt)
    addMessage(contact.id, 'you', txt, Date.now())
    setMeta(`pending_${contact.id}`, null)
    await msg.say(`已向 ${contact.name()} 发送主动消息：${txt}`)
    return
  }
  if (cmd === 'help') {
    await msg.say(`指令列表：
addtarget <微信名>
listtargets
force-proactive <微信名>
sendpro <微信名> <soft|funny|tease>
help`)
    return
  }
  await msg.say('未知命令，发送 help 查看指令')
}

/* ---------------- 被动消息处理 ---------------- */
bot.on('message', async (msg) => {
  try {
    if (msg.self()) return
    if (msg.room()) return
    const talker = msg.talker()
    const fromId = talker.id
    const text = msg.text().trim()

    // 如果是管理员（你），当作控制指令
    if (ADMIN_CONTACT && fromId === ADMIN_CONTACT.id) {
      await handleAdminCommand(text, msg)
      return
    }

    // 只处理在 targets 列表中的联系人
    const targets = JSON.parse(getMeta('targets')||'[]')
    if (!targets.includes(fromId)) return

    // 写入数据库— incoming
    upsertContact(talker.id, talker.name(), (getContact(talker.id)?.profile||{}))
    addMessage(talker.id, 'girl', text, Date.now())

    // 组装上下文
    const contactRow = getContact(talker.id)
    const profileText = profileToText(contactRow ? contactRow.profile : { name: talker.name() })
    const recent = getRecentMessages(talker.id, MAX_CONTEXT_MESSAGES)
    const recentText = recentConvToText(recent)
    const userPrompt = buildRespondUserPrompt(profileText, recentText, text)

    // LLM 生成
    let obj
    try {
      obj = await llmGenerateJSON(SYSTEM_PROMPT_RESPOND, userPrompt)
    } catch (e) {
      await ADMIN_CONTACT?.say(`LLM 生成失败：${e.message||e}`)
      return
    }
    // 保存 pending（meta）
    setMeta(`pending_${talker.id}`, JSON.stringify({ candidate: obj, incoming: text }))
    // 发送给管理员审批
    await ADMIN_CONTACT?.say(`来自 ${talker.name()}：${text}\nAI 推荐回复：\n1) ${obj.amm}\n2) ${obj.humor}\n3) ${obj.contrast}\n发送格式：send ${talker.name()} 1`)
  } catch (e) {
    console.error('message handler error', e)
  }
})

/* ---------------- 生成主动开场 ---------------- */
async function generateProactive(contact) {
  const contactRow = getContact(contact.id) || { profile: {} }
  const profileText = profileToText(contactRow.profile)
  const recent = getRecentMessages(contact.id, MAX_CONTEXT_MESSAGES)
  const recentText = recentConvToText(recent)
  const userPrompt = buildProactiveUserPrompt(profileText, recentText)
  const obj = await llmGenerateJSON(SYSTEM_PROMPT_PROACTIVE, userPrompt)
  return obj
}

/* ---------------- 主动调度（冷却机制） ---------------- */
function startProactiveScheduler() {
  // 每 30 分钟检查一次
  schedule.scheduleJob('*/30 * * * *', async () => {
    try {
      const targets = JSON.parse(getMeta('targets')||'[]')
      for (const id of targets) {
        const last = Number(getMeta(`lastProactive_${id}`) || 0)
        const hoursSince = (Date.now() - last) / (1000*60*60)
        if (hoursSince < PROACTIVE_INTERVAL_HOURS) continue
        const contact = await bot.Contact.find({ id }).catch(()=>null)
        if (!contact) continue
        const obj = await generateProactive(contact)
        setMeta(`pending_${id}`, JSON.stringify({ proactive: obj }))
        if (AUTO_SEND_PROACTIVE) {
          const toSend = obj.soft
          await contact.say(toSend)
          addMessage(contact.id, 'you', toSend, Date.now())
          setMeta(`lastProactive_${id}`, String(Date.now()))
          await ADMIN_CONTACT?.say(`自动向 ${contact.name()} 发送主动消息：${toSend}`)
        } else {
          await ADMIN_CONTACT?.say(`主动开场为 ${contact.name()} 生成（审批）：\nsoft: ${obj.soft}\nfunny: ${obj.funny}\ntease: ${obj.tease}\n发送请使用：sendpro ${contact.name()} <soft|funny|tease>`)
        }
      }
    } catch (e) {
      console.error('proactive scheduler error', e)
    }
  })
}

/* ---------------- 启动相关 ---------------- */
bot.on('scan', (qrcode, status) => {
  console.log('扫码登录，控制台会输出二维码或 url。status=', status)
})

bot.on('login', async user => {
  console.log('登录成功：', user)
  ADMIN_CONTACT = await bot.Contact.find({ name: ADMIN_NAME }).catch(()=>null)
  if (!ADMIN_CONTACT) ADMIN_CONTACT = await bot.Contact.find({ name: 'filehelper' }).catch(()=>null)
  if (ADMIN_CONTACT) await ADMIN_CONTACT.say('Rizz bot 已上线，发送 help 查看指令。')
  else console.warn('未找到管理员，请检查 ADMIN_NAME')
  startProactiveScheduler()
})

bot.on('error', e => console.error('Bot 错误：', e))

bot.start().then(()=>console.log('Bot 已启动')).catch(e=>{ console.error(e); process.exit(1) })
