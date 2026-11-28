export const diskSizes=[2,8,16,32,64];
export const profiles={
  test:{ram:512,disk:8,cores:1},
  linux:{ram:512,disk:8,cores:1},
  xp:{ram:512,disk:8,cores:1},
  vista:{ram:1024,disk:32,cores:1},
  win7:{ram:1024,disk:32,cores:1},
  win8:{ram:1536,disk:32,cores:2},
  win10:{ram:2047,disk:64,cores:2},
  win11:{ram:2047,disk:64,cores:2}
};
export function detectProfile(filename) {
  const match=/(?:windows|win)[ ._-]*(xp|vista|11|10|8(?:[._]1)?|7)(?!\d)/i.exec(filename);
  if(!match) return /vista/i.test(filename)?"vista":"linux";
  const version=match[1].toLowerCase();
  if(version==="xp" || version==="vista") return version;
  return "win"+version.split(/[._]/)[0];
}
