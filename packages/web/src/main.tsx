import '@cloudscape-design/global-styles/index.css';

import { bootstrap } from './bootstrap.js';

const container = document.getElementById('root');
if (container === null) throw new Error('#root is missing from index.html');
void bootstrap(container);
