import { readFileSync, writeFileSync } from 'node:fs';
import { splitVehicle } from './split.mjs';
import { vehicleSplitRules } from './models.mjs';

const [id, input, output] = process.argv.slice(2);
const { buffer, report } = splitVehicle(readFileSync(input), vehicleSplitRules[id]);
if (output) writeFileSync(output, buffer);
console.log(JSON.stringify(report, null, 1));
console.log('bytes', readFileSync(input).length, '->', buffer.length);
