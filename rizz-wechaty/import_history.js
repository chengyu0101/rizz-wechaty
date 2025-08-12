// import_history.js
import fs from 'fs'
import path from 'path'
import { upsertContact, addMessage, getContact } from './db.js'
import dotenv from 'dotenv'
dotenv.config()

// 使用： node import_history.js ./exports/xiaohong_chat.txt 小红 wxid_abc123
const args = process.argv.slice(2)
if (args.length < 3) {
  console.error('用法: node import_history.js <文件路径> <联系人微信名> <contact_id>')
  process.exit(1)
}
const file = args[0]
const contactName = args[1]
const contactId = args[2]
if (!fs.existsSync(file)) { console.error('文件不存在'); process.exit(1) }

const content = fs.readFileSync(file, 'utf8')
const lines = content.split(/\r?\n/).filter(Boolean)

// 简单解析规则：每行以 时间 空格 名字: 消息
const timeNameMsgRegex = /^(\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}:\d{2})\s+(.+?):\s*(.+)$/

upsertContact(contactId, contactName, {})

for (const line of lines) {
  const m = line.match(timeNameMsgRegex)
  if (m) {
    const ts = new Date(m[1]).getTime()
    const who = m[2].trim()
    const msg = m[3].trim()
    // 根据 who 区分角色（你或对方）
    let role = 'girl'
    // 如果 who 包含你的微信名（你本人的名字），则 role='you'
    // 请在调用时确认你的微信显示名
    // 这里简单判断：如果 who === contactName -> 对方；否则认为是你
    if (who !== contactName) role = 'you'
    addMessage(contactId, role, msg, ts)
  } else {
    // 若无法解析，按顺序追加为对方消息
    addMessage(contactId, 'girl', line.trim(), Date.now())
  }
}
console.log('导入完成：', file)
