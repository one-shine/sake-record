// 飲んだ日の和文表記。**この1本だけが決める**(詳細と「保存した」の通知が同じ書き方をする)。

/** `YYYY-MM-DD` を和文に。**形が違う値は加工せずそのまま出す**(勝手に補正して隠さない) */
export function formatDrankOn(drankOn: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(drankOn)
  if (parts === null) return drankOn
  return `${String(Number(parts[1]))}年${String(Number(parts[2]))}月${String(Number(parts[3]))}日`
}
