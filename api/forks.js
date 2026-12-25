import { endpoint, getForks } from '../lib/github.js';

export default endpoint(['user'], 6, getForks);
