// The gateway is the only public entrypoint. The standalone web server stays on loopback.
import net from 'node:net'
const key = process.env.MATOS_RELAY_TOKEN
if (!key || key.length < 32) throw Error('Workspace token required')
const relay = net.createServer((client) => {
  client.setTimeout(15000, () => client.destroy())
  client.on('error', () => client.destroy())
  let data = Buffer.alloc(0)
  const read = (part) => {
    data = Buffer.concat([data, part])
    if (data.length < key.length + 1) return
    if (data.subarray(0, key.length + 1).toString() !== key + '\n') return client.destroy()
    client.off('data', read)
    client.setTimeout(0)
    const dst = net.connect(17463, '127.0.0.1')
    dst.on('error', () => client.destroy())
    dst.on('close', () => client.destroy())
    client.on('close', () => dst.destroy())
    dst.write(data.subarray(key.length + 1))
    client.pipe(dst).pipe(client)
  }
  client.on('data', read)
})
relay.listen(18080, '0.0.0.0')
