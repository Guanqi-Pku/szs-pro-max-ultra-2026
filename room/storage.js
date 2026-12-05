const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function createRoomStorage(directory, onError = console.error) {
  if (!directory) return { load: () => [], save: () => {} }

  const root = path.resolve(directory)
  fs.mkdirSync(root, { recursive: true })

  return {
    load() {
      const rooms = []
      for (const filename of fs.readdirSync(root)) {
        if (!/^[2-9A-HJ-NP-Z]{6}\.json$/.test(filename)) continue
        try {
          const room = JSON.parse(fs.readFileSync(path.join(root, filename), 'utf8'))
          if (room.version !== 1 || filename !== room.code + '.json') {
            throw new Error('Unsupported room data')
          }
          rooms.push(room)
        } catch (error) {
          onError('无法恢复房间 ' + filename, error)
        }
      }
      return rooms
    },
    save(room) {
      const target = path.join(root, room.code + '.json')
      const temporary = path.join(root, '.' + room.code + '-' + randomUUID() + '.tmp')
      try {
        fs.writeFileSync(temporary, JSON.stringify(room), { flag: 'wx', mode: 0o600 })
        fs.renameSync(temporary, target)
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
      }
    },
  }
}

module.exports = { createRoomStorage }
