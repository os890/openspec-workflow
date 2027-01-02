// The dashboard offers some features only on macOS; the pictures show them too (loaded with node --import).
import os from 'node:os';
Object.defineProperty(process, 'platform', { value: 'darwin' });
os.release = () => '24.6.0'; // macOS 15.6, as bin/sw_vers says
