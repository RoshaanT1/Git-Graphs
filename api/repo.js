import { endpoint, getRepo } from '../lib/github.js';

export default endpoint(['owner', 'repo'], 24, getRepo);
