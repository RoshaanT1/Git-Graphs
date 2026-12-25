import { endpoint, getFollow } from '../lib/github.js';

export default endpoint(['by', 'user'], 24, getFollow);
