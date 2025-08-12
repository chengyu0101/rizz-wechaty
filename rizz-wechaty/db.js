// db.js
import Database from 'better-sqlite3'
import fs from 'fs'
import path from 'path'
import dotenv from 'dotenv'
dotenv.config()

const DB_PATH = process.env.SQLITE_DB_PATH || path.resolve(process.cwd(), 'data', 'rizz.sqlite')
const dir = path.dirname(DB_PATH)
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

const db = new Database(DB_PATH)

db.pragma('journal_mode = WAL')

// 初始化表
db.prepare(`
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  name TEXT,
  profile TEXT,
  updated_at INTEGER
)`).run()

db.prepare(`
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id TEXT,
  role TEXT, -- 'girl'|'you'|'bot'
  content TEXT,
  ts INTEGER
)`).run()

db.prepare(`
CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
)`).run()

export function upsertContact(id, name, profile = {}) {
  const now = Date.now()
  const stmt = db.prepare(`INSERT INTO contacts(id,name,profile,updated_at)
    VALUES(@id,@name,@profile,@now)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, profile=excluded.profile, updated_at=@now`)
  stmt.run({ id, name, profile: JSON.stringify(profile), now })
}

export function getContact(id) {
  const row = db.prepare(`SELECT * FROM contacts WHERE id = ?`).get(id)
  if (!row) return null
  row.profile = row.profile ? JSON.parse(row.profile) : {}
  return row
}

export function listContacts() {
  return db.prepare(`SELECT id,name,profile,updated_at FROM contacts`).all().map(r => {
    r.profile = r.profile ? JSON.parse(r.profile) : {}
    return r
  })
}

export function addMessage(contact_id, role, content, ts = Date.now()) {
  db.prepare(`INSERT INTO messages(contact_id,role,content,ts) VALUES(?,?,?,?)`)
    .run(contact_id, role, content, ts)
}

export function getRecentMessages(contact_id, limit = 40) {
  return db.prepare(`SELECT role,content,ts FROM messages WHERE contact_id = ? ORDER BY ts DESC LIMIT ?`)
    .all(contact_id, limit)
    .reverse()
}

export function setMeta(k, v) {
  db.prepare(`INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).run(k, v)
}

export function getMeta(k) {
  const r = db.prepare(`SELECT v FROM meta WHERE k = ?`).get(k)
  return r ? r.v : null
}

export default db
