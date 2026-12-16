import './env';
import { getDb, setSetting } from '../src/lib/db';
const on = process.argv[2] === 'on';
setSetting(getDb(), 'trading_on', on).then(() => {
  console.log(on ? 'The pilot is ON. It will trade, read email and send reports by itself.' : 'The pilot is OFF. Anything held stays held, and will not be sold until it is on again.');
  process.exit(0);
}, (e) => { console.error(e.message); process.exit(1); });
