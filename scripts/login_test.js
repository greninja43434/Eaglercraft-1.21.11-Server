// Real Minecraft Java login self-test for the public server address.
// Usage: node login_test.js <host> <port> [username] [password] [version]
// Prints one line: LOGIN_TEST_RESULT {json}
const mineflayer = require('mineflayer')

const host = process.argv[2]
const port = parseInt(process.argv[3], 10)
const username = process.argv[4] || 'JavaSelfTest'
const password = process.argv[5] || 'SelfTest12345'
const version = process.argv[6] || '1.21.11'

const result = {
  ok: false,
  joined: false,
  username,
  version,
  host,
  port,
  position: null,
  dimension: null,
  players_seen: null,
  error: null
}

let finished = false
function finish() {
  if (finished) return
  finished = true
  result.ok = result.joined === true
  console.log('LOGIN_TEST_RESULT ' + JSON.stringify(result))
  process.exit(result.ok ? 0 : 1)
}

const bot = mineflayer.createBot({
  host,
  port,
  username,
  version,
  auth: 'offline',
  hideErrors: true,
  checkTimeoutInterval: 25000
})

let sentCredentials = false
bot.on('login', () => {
  if (sentCredentials) return
  sentCredentials = true
  setTimeout(() => {
    try { bot.chat('/register ' + password + ' ' + password) } catch (err) { /* ignore */ }
  }, 1500)
  setTimeout(() => {
    try { bot.chat('/login ' + password) } catch (err) { /* ignore */ }
  }, 4000)
})

bot.on('spawn', () => {
  if (result.joined) return
  result.joined = true
  const pos = bot.entity && bot.entity.position
  result.position = pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : null
  result.dimension = (bot.game && bot.game.dimension) || null
  result.players_seen = Object.keys(bot.players || {}).length
  setTimeout(finish, 1000)
})

bot.on('kicked', (reason) => {
  if (result.joined) return
  result.error = 'kicked: ' + JSON.stringify(reason).slice(0, 200)
  finish()
})

bot.on('error', (err) => {
  if (result.joined) return
  result.error = String((err && err.message) || err).slice(0, 200)
  finish()
})

bot.on('end', (reason) => {
  if (result.joined) return
  result.error = 'connection ended: ' + String(reason).slice(0, 120)
  finish()
})

setTimeout(() => {
  if (result.joined) return
  result.error = result.error || 'timeout waiting for the player to spawn'
  finish()
}, 34000)
