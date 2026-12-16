import './env';
import { getDb, migrate } from '../src/lib/db';
migrate(getDb()).then(() => { console.log('Database is ready.'); process.exit(0); }, (e) => { console.error(e.message); process.exit(1); });
