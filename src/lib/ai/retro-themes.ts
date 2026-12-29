// These are fixed ramps, shared by the picker and server. Index zero is the backdrop.
export const RETRO_THEMES = [
  { name: "Classic 16", colors: "101322 383e55 62697c adc1d1 fff6dd 70312c bf5028 ff862c ffd060 14513a 28804b 77d650 1d5194 38bcea b2325e 8854b8" },
  { name: "Arcade Cyan", colors: "0b1120 182942 325279 89c7df f8fafc 103b64 03689c 029aca 38bdf8 075454 0c928c 34d399 4257c8 a4faff ff7777 ffdf82" },
  { name: "Synth Violet", colors: "120c24 332359 65518c be9cda f5f3ff 5e256b aa3576 ec4899 ff95ce 392586 7142c9 a78bfa 2465b1 55dbef ff8466 ffd983" },
  { name: "Emerald CRT", colors: "0c1914 1c403a 558176 a1cfc1 ecfdf5 613927 b6712b fbbf24 ffe8a0 14532d 059669 34d399 266478 5de4e7 83c832 c5fc86" },
  { name: "Sunset Ember", colors: "1c120c 44293a 83646a d3aa93 fff7ed 751f24 bc3922 ea580c fb923c 743062 da4672 ff9396 21528d 38bdf8 ffc548 ffe6a6" },
].map(({ name, colors }) => ({ name, colors: colors.split(" ").map(v => "#" + v) }));

export function avatarTheme(name?: string) {
  return RETRO_THEMES.find(t => t.name === (name ?? "Classic 16"));
}
