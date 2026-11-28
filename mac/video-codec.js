"use strict";
// Decode an independent raw LZ4 block into storage reused by the video worker.
function unpackVideoBlock(source, wireLength, target) {
  let input = 4, output = 0;
  function length(value) {
    if (value === 15) {
      let extra;
      do {
        if (input >= wireLength) throw Error("Bloque de video incompleto.");
        extra = source[input++];
        value += extra;
      } while (extra === 255);
    }
    return value;
  }
  while (input < wireLength) {
    const token = source[input++];
    const literals = length(token >>> 4);
    if (input + literals > wireLength || output + literals > target.length)
      throw Error("Longitud de video no válida.");
    target.set(source.subarray(input,input+literals),output);
    input += literals;
    output += literals;
    if (input === wireLength) break;
    if (input+2 > wireLength) throw Error("Referencia de video incompleta.");
    const distance = source[input] | source[input+1]<<8;
    input += 2;
    const match = length(token & 15) + 4;
    if (!distance || distance>output || output+match>target.length) throw Error("Referencia de video inválida.");
    const start = output-distance;
    let available = distance;
    const end = output+match;
    while (output<end) {
      const count = Math.min(available,end-output);
      target.copyWithin(output,start,start+count);
      output += count;
      available += count;
    }
  }
  if (output !== target.length) throw Error("Cuadro de video incompleto.");
}
