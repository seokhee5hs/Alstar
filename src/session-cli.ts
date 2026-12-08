import { identity, roles } from './domain.ts'
import { issueSession, openDatabase } from './db.ts'

const userId = identity.safeParse(process.argv[2])
const role = roles.safeParse(process.argv[3])
if (!userId.success || !role.success) {
  console.error('Usage: npm run -s session -- <user-id> <operator|viewer>')
  process.exit(1)
}

const db = openDatabase()
try {
  console.log(issueSession(db, { userId: userId.data, role: role.data }))
} finally {
  db.close()
}
