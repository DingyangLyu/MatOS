export type GatewaySqliteStatement = {
  run: (...params: unknown[]) => unknown
  get: (...params: unknown[]) => unknown
  all: (...params: unknown[]) => unknown[]
}

export type GatewaySqliteDatabase = {
  exec: (sql: string) => unknown
  query: (sql: string) => GatewaySqliteStatement
  transaction: <T>(fn: () => T) => T
  close: () => void
}

type BunSqliteModule = {
  Database: new (
    path: string,
    options?: { create?: boolean },
  ) => {
    exec: (sql: string) => unknown
    query: (sql: string) => GatewaySqliteStatement
    close: () => void
  }
}

type NodeSqliteModule = {
  DatabaseSync: new (path: string) => {
    exec: (sql: string) => unknown
    prepare: (sql: string) => {
      run: (...params: unknown[]) => unknown
      get: (...params: unknown[]) => unknown
      all: (...params: unknown[]) => unknown[]
    }
    close: () => void
  }
}

function isBunRuntime(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined'
}

export async function openGatewaySqliteDatabase(path: string): Promise<GatewaySqliteDatabase> {
  const wrap = (db: Omit<GatewaySqliteDatabase, 'transaction'>): GatewaySqliteDatabase => {
    // The gateway process and MatOS CLI commands (`matos gateway users ...`)
    // open the same database file from separate processes. Without a busy
    // timeout, a write that collides with another process's write transaction
    // fails immediately with SQLITE_BUSY instead of waiting for the lock.
    db.exec('PRAGMA busy_timeout = 5000')
    let inTransaction = false
    return {
      exec: (sql) => db.exec(sql),
      query: (sql) => db.query(sql),
      transaction: (fn) => {
        if (inTransaction) {
          throw new Error('Nested MatOS gateway SQLite transactions are not supported')
        }
        inTransaction = true
        db.exec('BEGIN IMMEDIATE')
        try {
          const result = fn()
          db.exec('COMMIT')
          return result
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        } finally {
          inTransaction = false
        }
      },
      close: () => db.close(),
    }
  }

  if (isBunRuntime()) {
    const specifier = 'bun:sqlite'
    const { Database } = (await import(specifier)) as BunSqliteModule
    return wrap(new Database(path, { create: true }))
  }

  const specifier = 'node:sqlite'
  const { DatabaseSync } = (await import(specifier)) as NodeSqliteModule
  const db = new DatabaseSync(path)
  return wrap({
    exec: (sql) => db.exec(sql),
    query: (sql) => {
      const statement = db.prepare(sql)
      return {
        run: (...params) => statement.run(...params),
        get: (...params) => statement.get(...params),
        all: (...params) => statement.all(...params),
      }
    },
    close: () => db.close(),
  })
}
