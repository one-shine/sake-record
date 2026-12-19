// 記録の作成・編集フォーム。SPEC の見出し機能「**写真を選んで銘柄を選ぶだけで1本記録できる**」の
// 実体で、入力は最短にする(飲みながら使う)。
//
// ## 呼び側への要求: `<RecordForm key={editingId ?? 'new'}>`
//
// **同型のコンポーネントを三項で入れ替えると React は Fiber を再利用し、state が持ち越される。**
// このフォームは初期値を props から `useState` の初期化で1回だけ取るので、`key` が無いまま
// 別の記録に切り替えると**前の記録の入力がそのまま残り、別の記録に上書き保存される**
// (brain の既知事故。RecordForm.test.tsx がこの事故を再現して固定している)。
// props 変化を effect で state に流し込む「自動同期」は入れない — 本人が編集中の値を
// 黙って捨てる別の事故になるので、同一性は `key` で表明させるのが正しい。
// 取り違えたときに黙って壊れないよう、dev では mount 後の `record.id` 変化を console.error で言う。
//
// ## この画面が引き受けている決定
//
// 1. **銘柄が分からない記録も保存できる。** 銘柄欄が空なら `unknown`、書いたが候補から選んで
//    いなければ `unlinked`。**推定で紐付けない**(ルール9)。必須は日付だけ。
// 2. **紐付けの由来を偽らない。** 候補から選んだ紐付けは `manual`(本人の判断)。取り込み時に
//    機械が当てた `auto` / `alias` は、**銘柄欄に触っていない限り書き換えない** —
//    場所やメモを直しただけでバッジが `手動` に変わると、由来の記録が壊れる。
// 3. **表記を変えたら紐付けを外す。** `獺祭` と打ち直したのに `紀土` の紐付けが残ると、
//    銘柄名と紐付け先が食い違った行が黙って生まれる。外したことは画面に出す(無音で変えない)。
// 4. **写真の欄は `../PhotoPicker/PhotoPicker.tsx` に委ねる。** サムネイル生成・失敗文言・
//    プレビューの object URL の始末はあちらが持つ(HEIC 案内や「50KB に収まらない」の文言の唯一の
//    出所は `lib/image/resize.ts`)。ここが持つのは **生成中は保存を止める** ことだけ —
//    途中で保存が通ると写真なしで保存され、「付けたのに付いていない」という無音の失敗になる。
// 5. **バッジの対応表は `../Timeline/linkStatus.ts` から引く**(唯一の出所。ルール9)。
// 6. 入力があるまま閉じようとしたら自作の確認ダイアログを出す(OS の `confirm()` は使わない)。
// 7. **OCR は補助で、銘柄は決めない。** `../OcrAssist/OcrAssist.tsx` は候補を出すだけで、
//    選ばれた候補は `handlePick`(= `BrandSuggest` と同じ受け口)に流す — 県・蔵元・6軸が
//    埋まる経路を2本持たない。OCR にかけるのは**原寸の元ファイル**で、これは
//    `PhotoPicker` の `onSourceChange` から受けて state に持つだけ(**保存はしない**)。

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { RecentBrand } from '../../domain/recentBrands.ts'
import { createBrandBrowser } from '../../domain/browseBrands.ts'
import { createSuggester, type SuggesterTables } from '../../domain/suggest.ts'
import type {
  FlavorAxisKey,
  FlavorChart,
  LinkStatus,
  Rating,
  SakeRecord,
} from '../../domain/types.ts'
import type { NewRecord } from '../../store/records.ts'
import { clearFormDraft, saveFormDraft, type FormDraft } from '../../store/draft.ts'
import { OcrAssist, type LabelRecognizer } from '../OcrAssist/OcrAssist.tsx'
import type { PickedBrand } from '../common/pickedBrand.ts'
import { PhotoPicker, type PhotoResizer } from '../PhotoPicker/PhotoPicker.tsx'
import { LinkStatusBadge } from '../Timeline/LinkStatusBadge.tsx'
import { linkStatusBadge } from '../Timeline/linkStatus.ts'
import { ConfirmDialog } from '../common/ConfirmDialog.tsx'
import { Overlay } from '../common/Overlay.tsx'
import { describeError } from '../common/errors.ts'
import { BrandBrowser } from './BrandBrowser.tsx'
import { BrandSuggest } from './BrandSuggest.tsx'
import { keepsOwnLabel } from './keepsOwnLabel.ts'
import { DateInput } from './DateInput.tsx'
import { RatingInput } from './RatingInput.tsx'

/**
 * サジェストと紐付け表示に要るテーブル束。`SakenowaTables` = `SuggesterTables` そのままで、
 * `DecodedTables` がこれを満たす(索引は要求しない — テストが数件のリテラルから組める)。
 */
export type RecordFormTables = SuggesterTables

/**
 * 保存する値。`sourceNo`(元ログの No.)だけは**この画面が触らない**ので外す:
 * 新規は `null`、編集は既存値を保つ、という判断は呼び側(store 呼び出し側)の関心。
 * `NewRecord` から導くので `SakeRecord` に項目が増えたらここがコンパイルエラーになる。
 */
export type RecordDraft = Omit<NewRecord, 'sourceNo'>

export type RecordFormProps = {
  /**
   * 最近飲んだ銘柄（新しい順）。**新規作成のときだけ**押せる形で出す。
   * 同じ銘柄を何度も飲む記録なので、2回目以降は打たずに1タップで紐付く。
   * 押した先は `handlePick` = 手打ちのサジェストや OCR と同じ受け口（紐付けの経路を増やさない）。
   */
  recentBrands?: readonly RecentBrand[]

  /** 編集対象。`null` / 省略で新規。**呼び側は `key={editingId ?? 'new'}` を必ず渡す** */
  record?: SakeRecord | null
  tables: RecordFormTables
  /**
   * 保存。**閉じるかどうかは呼び側が決める**(この画面は開いたまま待つ)。
   * 拒否したらその理由をこの画面が出す(保存できたのかどうかを黙らせない)。
   */
  onSubmit: (draft: RecordDraft) => void | Promise<void>
  /** 取消 / 閉じる。入力があるときは確認を経てから呼ばれる */
  onCancel: () => void
  /** 「今日」`'YYYY-MM-DD'`。既定は端末のローカル日付。テストと時計ずれの検証のために注入できる */
  today?: string
  /**
   * 写真 → サムネイル。既定は `PhotoPicker` の既定(= `resizeToThumbnail`)。
   * canvas も `createImageBitmap` も jsdom に無いのでテストはここを差し替える。
   */
  resizePhoto?: PhotoResizer
  /**
   * 写真 → 読めた文字。既定は `OcrAssist` の既定(= `recognizeLabel`)。
   * WebAssembly も Worker も jsdom に無いのでテストはここを差し替える。
   */
  recognizePhoto?: LabelRecognizer
  /**
   * 端末に退避してある書きかけ(B88)。**この対象のものだけ**が渡る前提。
   * 渡されても自動では流し込まず、「復元する / 破棄する」を出して本人に選ばせる。
   */
  savedDraft?: FormDraft | null
  /**
   * 書きかけの退避先。既定は `store/draft.ts`。**投げない口**にしてある —
   * 退避に失敗しても入力を止める理由が無い(退避は足すもので、保存の前提ではない)。
   */
  draftStore?: DraftStore
}

/** 書きかけの退避先。`resizePhoto` などと同じく副作用を注入する形にする */
export type DraftStore = {
  save: (draft: FormDraft) => void
  clear: () => void
}

/** 既定の退避先。**拒否を握り潰す** — 退避の失敗が入力や保存を止めてはいけない */
const defaultDraftStore: DraftStore = {
  save: (draft) => {
    void saveFormDraft(draft).catch(() => undefined)
  },
  clear: () => {
    void clearFormDraft().catch(() => undefined)
  },
}

/** いま紐付いている銘柄。`origin` は「本人が触ったか」= `linkStatus` を保つ根拠 */
type LinkState = {
  brandId: number
  /** 表示名。保存済みの名前を優先する(上流から銘柄が消えても表示が消えない) */
  brandName: string | null
  prefecture: string | null
  breweryName: string | null
  /** `initial` = 記録が既に持っていた紐付け(本人はまだ触っていない) */
  origin: 'initial' | 'picked'
}

type Resolved = {
  brandId: number | null
  brandName: string | null
  status: LinkStatus
  prefecture: string | null
}

/**
 * f1..f6 の日本語ラベル。**値の単位は 0-100 の整数**(さけのわ原値の 0.0-1.0 ではない)。
 *
 * 同じ表が `../RecordDetail/RecordDetail.tsx` にもある(あちらは export していない)。
 * 6軸ラベルの出所を1箇所にする整理は RecordDetail 側に手を入れる必要があるので、
 * ここでは同じ順・同じ語で持つに留める(ラベルが増減する類の表ではない)。
 */
const FLAVOR_AXES: readonly { key: FlavorAxisKey; label: string }[] = [
  { key: 'f1', label: '華やか' },
  { key: 'f2', label: '芳醇' },
  { key: 'f3', label: '重厚' },
  { key: 'f4', label: '穏やか' },
  { key: 'f5', label: 'ドライ' },
  { key: 'f6', label: '軽快' },
]

const TEXT_FIELD =
  'mt-1 w-full rounded border border-line-strong bg-field px-2.5 py-1.5 text-base text-ink placeholder:text-ink-faint pointer-fine:text-sm'
const LABEL = 'text-xs text-ink-muted'
const QUIET_BUTTON =
  'whitespace-nowrap rounded border border-line-strong px-2.5 py-1 text-xs text-ink'

/**
 * 書きかけを退避するまでの待ち(ms)。**打つたびに書かないため**の間。
 * 短くすると変換中に詰まり、長くすると「直前に打った分だけ戻らない」が増える。
 */
const DRAFT_SAVE_DELAY_MS = 700

/**
 * 退避した時刻の見せ方。**秒は出さない**(下書きの新しさに対して細かすぎる)。
 * 読めない値はそのまま出す(整形できないことを隠して別の日時に見せない)。
 */
function formatSavedAt(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(at.getMonth() + 1)}/${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * 端末のローカル日付。**UTC で取らない** — 日本時間の朝9時前が前日になり、
 * 「今日」の既定値が1日ずれる(飲んだ日の記録では致命的)。
 */
function localToday(): string {
  const at = new Date()
  const month = String(at.getMonth() + 1).padStart(2, '0')
  const day = String(at.getDate()).padStart(2, '0')
  return `${String(at.getFullYear()).padStart(4, '0')}-${month}-${day}`
}

/**
 * 保存する紐付けを決める。**唯一の判断箇所**(バッジの表示と保存値を同じ関数から出す
 * — 別々に書くと「画面は未紐付けなのに `auto` で保存される」がありえる)。
 *
 * - 候補から選んだ → `manual`(本人の判断)。ただし**記録が元から持っていた紐付けに触っていない
 *   なら元の `linkStatus` を保つ**(auto/alias を編集のたびに手動へ書き換えない)
 * - 選んでいない & 表記も元のまま → 元の状態を保つ(ログ由来の `unlinked` / `unknown` と県を残す)
 * - 選んでいない & 表記が空 → `unknown`(記録時点で銘柄が判読できていない)
 * - 選んでいない & 表記あり → `unlinked`。**県は空にする**(別の銘柄名に前の県を残さない)
 */
function resolveLink(record: SakeRecord | null, link: LinkState | null, label: string): Resolved {
  // **保存済みの表記も trim して比べる。** `label` は入力欄を trim した値なので、生の
  // `record.brandLabel` と比べると**末尾に空白がある記録を開いただけで「触った」と判定される**
  // (開いた時点でバッジが `手動` に変わり、場所だけ直して保存すると由来が `manual` で潰れる /
  //  未紐付けの記録は県が消える)。ログのパーサは全セルを trim するが、バックアップ JSON の
  // 取り込みは型しか見ない(`domain/backupSchema.ts`)ので、空白付きの表記は実際に入り得る。
  const untouchedLabel = record !== null && label === record.brandLabel.trim()

  if (link !== null) {
    const keep =
      record !== null && link.origin === 'initial' && untouchedLabel ? record.linkStatus : null
    return {
      brandId: link.brandId,
      brandName: link.brandName,
      status: keep ?? 'manual',
      prefecture: link.prefecture,
    }
  }

  if (record !== null && untouchedLabel && record.sakenowaBrandId === null) {
    return {
      brandId: null,
      brandName: null,
      status: record.linkStatus,
      prefecture: record.prefecture,
    }
  }

  // **表記に触っていないなら県を消さない**(B99)。「県は空にする」の根拠は
  // *別の銘柄名に前の県を残さない* ことなので、**表記を変えた場合の話**。
  // 表記に触れず「紐付けを外す」だけ押した記録まで県が消えると、
  // 手動紐付け画面の解除(`applyManualLink.ts` の `UNLINKED_LINK`。**都道府県は消さない**と
  // 明文で決めてある)と結果が食い違う — **どちらの画面で解除したかで結果が変わる**のは
  // 説明できない。県は産地タブの塗りと集計の鍵なので、気付くのは本数が減ってから。
  if (record !== null && untouchedLabel) {
    return {
      brandId: null,
      brandName: null,
      status: label === '' ? 'unknown' : 'unlinked',
      prefecture: record.prefecture,
    }
  }

  return {
    brandId: null,
    brandName: null,
    status: label === '' ? 'unknown' : 'unlinked',
    prefecture: null,
  }
}

export function RecordForm({
  record = null,
  tables,
  recentBrands = [],
  onSubmit,
  onCancel,
  today: todayProp,
  resizePhoto,
  recognizePhoto,
  savedDraft = null,
  draftStore = defaultDraftStore,
}: RecordFormProps) {
  // 「今日」は mount 時に1回だけ確定させる。日付をまたいだ瞬間に既定値が動くと、
  // 打ちかけの記録の日付が黙って変わる(前日/今日/翌日ボタンの基準もずれる)
  const [today] = useState(() => todayProp ?? localToday())

  // サジェスタと索引は**テーブル1つにつき1回だけ**組む。3264件の正規化をキーストロークごとに
  // やると日本語入力の変換中(1文字ごとに input が飛ぶ)に詰まる(domain/suggest.ts の設計)。
  const lookups = useMemo(() => {
    const brandById = new Map(tables.brands.map((brand) => [brand.id, brand]))
    const breweryById = new Map(tables.breweries.map((brewery) => [brewery.id, brewery]))
    // areaId 0 は「その他」で都道府県ではない。県名として引けるようにしない
    const areaNameById = new Map(
      tables.areas.filter((area) => area.id !== 0).map((area) => [area.id, area.name]),
    )
    const chartByBrandId = new Map<number, FlavorChart>(
      tables.flavorCharts.map((chart) => [chart.brandId, chart]),
    )
    return {
      suggest: createSuggester(tables),
      browse: createBrandBrowser(tables),
      brandById,
      breweryById,
      areaNameById,
      chartByBrandId,
    }
  }, [tables])

  /** 記録が既に持っている紐付け。**銘柄名は保存済みの値を優先**(上流から消えても表示が残る) */
  function initialLink(): LinkState | null {
    if (record === null || record.sakenowaBrandId === null) return null
    const brand = lookups.brandById.get(record.sakenowaBrandId)
    const brewery = brand === undefined ? undefined : lookups.breweryById.get(brand.breweryId)
    const breweryName = brewery?.name.trim() ?? ''
    return {
      brandId: record.sakenowaBrandId,
      brandName: record.brandName ?? brand?.name ?? null,
      // 記録の値が先。無いときだけ 銘柄 → 蔵 → エリア を辿る。**これは推定ではない** —
      // 紐付け先が確定している銘柄の県で、候補から選び直したときに入る値と同じ経路
      // (BrandSuggest 側も areaId 0 を県として扱わない)。辿れなければ null のまま。
      prefecture:
        record.prefecture ??
        (brewery === undefined ? null : (lookups.areaNameById.get(brewery.areaId) ?? null)),
      breweryName: breweryName === '' ? null : breweryName,
      origin: 'initial',
    }
  }

  // 初期値は mount 時に1回だけ確定させる。**props 変化を state に流し込む effect は作らない**
  // (呼び側が `key` で作り直す。ファイル冒頭の設計)
  const [initial] = useState(() => ({
    drankOn: record?.drankOn ?? today,
    brandLabel: record?.brandLabel ?? '',
    link: initialLink(),
    spec: record?.spec ?? '',
    rating: record?.rating ?? null,
    place: record?.place ?? '',
    note: record?.note ?? '',
    thumbnail: record?.thumbnail ?? null,
  }))

  const [drankOn, setDrankOn] = useState(initial.drankOn)
  const [brandLabel, setBrandLabel] = useState(initial.brandLabel)
  const [link, setLink] = useState<LinkState | null>(initial.link)
  const [linkCleared, setLinkCleared] = useState(false)
  const [spec, setSpec] = useState(initial.spec)
  const [rating, setRating] = useState<Rating | null>(initial.rating)
  const [place, setPlace] = useState(initial.place)
  const [note, setNote] = useState(initial.note)
  const [thumbnail, setThumbnail] = useState<ArrayBuffer | null>(initial.thumbnail)
  /**
   * この画面で選ばれた**原寸の元ファイル**。OCR に渡すためだけに持つ。
   * **下書きにも記録にも入らない**(保存されるのは `thumbnail` だけ)ので `dirty` にも数えない
   * — 写真を選べば `thumbnail` が変わるので、これを見なくても未保存の入力は検出できる。
   */
  const [photoSource, setPhotoSource] = useState<File | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  /** 日付だけの検証結果。**日付欄の隣に出す**(画面の下だけに出すと入力箇所と結び付かない) */
  const [dateError, setDateError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [discarding, setDiscarding] = useState(false)
  /**
   * 「一覧から選ぶ」の開閉。**この画面が持つ** — OCR が外れたときに `OcrAssist` の
   * 「一覧から銘柄を選ぶ」から開けるようにするため(部品の中に閉じていると外から開けない)。
   */
  const [browseOpen, setBrowseOpen] = useState(false)
  /**
   * 退避してある書きかけを勧めているか(B88)。**mount 時に1回だけ決める** —
   * props の変化を state に流し込まないこの画面の作法に合わせる。
   * `null` に落ちるのは本人が「復元する」か「破棄する」を押したときだけ。
   */
  const [offered, setOffered] = useState<FormDraft | null>(savedDraft)
  /** 一覧の位置。OCR の失敗欄から開いたときに、画面をそこまで送るために持つ */
  const browseRef = useRef<HTMLDivElement | null>(null)
  /** 日付欄の位置。保存を押して日付が未成立だったときに、画面をそこまで送る(B104) */
  const dateRef = useRef<HTMLDivElement | null>(null)

  const formId = useId()
  const specId = useId()
  const placeId = useId()
  const noteId = useId()

  // `key` の取り違えを黙らせない。dev で mount 後に record の id が変わったら言う
  // (この経路に入ったフォームは前の記録の入力を持ったまま別の記録を上書きする)
  const mountedRecordId = useRef<string | null>(record?.id ?? null)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    if ((record?.id ?? null) === mountedRecordId.current) return
    console.error(
      'RecordForm: mount 後に record の id が変わった。<RecordForm key={editingId ?? "new"}> で作り直すこと（前の記録の入力が残り、別の記録に上書き保存される）',
    )
  })

  const label = brandLabel.trim()
  const resolved = resolveLink(record, link, label)
  const badge = linkStatusBadge(resolved.status)
  const chart = link === null ? undefined : lookups.chartByBrandId.get(link.brandId)

  const dirty =
    drankOn !== initial.drankOn ||
    brandLabel !== initial.brandLabel ||
    (link?.brandId ?? null) !== (initial.link?.brandId ?? null) ||
    spec !== initial.spec ||
    rating !== initial.rating ||
    place !== initial.place ||
    note !== initial.note ||
    thumbnail !== initial.thumbnail

  /**
   * 書きかけを端末に退避する(B88)。**打つたびには書かない** — 1文字ごとに IndexedDB を
   * 叩くと日本語入力の変換中(1文字ごとに input が飛ぶ)に詰まる。少し待ってから1回書く。
   *
   * **`dirty` でないときは書かない。** 開いただけのフォームで下書きを作ると、次に開いた人に
   * 「書きかけが残っている」と嘘を言うことになる。
   *
   * **捨てるのは「この画面で一度打ってから消した」ときだけ。** 開いた直後に無条件で捨てると、
   * *別の記録*の下書きを持ったまま違うフォームを開いただけで、その下書きが消える
   * (退避は1件しか持たないので、消えたら二度と戻らない)。勧めている最中(`offered`)も
   * 同じ理由で捨てない — 本人が「書きかけを戻す」を押す前にその下書きを消すことになる。
   *
   * `submitting` の間は触らない — 保存が通れば `handleSubmit` が捨て、失敗すれば
   * 書きかけとして残っているべきなので、どちらでもここが割り込む理由が無い。
   */
  const everDirty = useRef(false)
  useEffect(() => {
    if (submitting) return
    if (!dirty) {
      if (everDirty.current && offered === null) draftStore.clear()
      return
    }
    everDirty.current = true
    const timer = setTimeout(() => {
      draftStore.save({
        editingId: record?.id ?? null,
        drankOn,
        brandLabel,
        link,
        linkCleared,
        spec,
        rating,
        place,
        note,
        thumbnail,
        savedAt: new Date().toISOString(),
      })
    }, DRAFT_SAVE_DELAY_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [
    dirty,
    submitting,
    offered,
    draftStore,
    record,
    drankOn,
    brandLabel,
    link,
    linkCleared,
    spec,
    rating,
    place,
    note,
    thumbnail,
  ])

  /** 勧めた書きかけを本文に入れる。**押されたときだけ**(開いた瞬間に流し込まない) */
  function restoreDraft() {
    if (offered === null) return
    setDrankOn(offered.drankOn)
    setBrandLabel(offered.brandLabel)
    setLink(offered.link)
    setLinkCleared(offered.linkCleared)
    setSpec(offered.spec)
    setRating(offered.rating)
    setPlace(offered.place)
    setNote(offered.note)
    setThumbnail(offered.thumbnail)
    setOffered(null)
    // 退避したものは役目を終えた。**残すと次に開いたときも同じものを勧める**
    draftStore.clear()
  }

  function discardDraft() {
    setOffered(null)
    draftStore.clear()
  }

  function handleLabelChange(next: string) {
    setBrandLabel(next)
    // 表記を変えたら紐付けは外す。銘柄名と紐付け先が食い違った行を作らない
    if (link !== null) {
      setLink(null)
      setLinkCleared(true)
    }
  }

  /**
   * 最近の銘柄をチップにする。**銘柄マスタに残っているものだけ**（上流から消えた銘柄を
   * 押せる形で出すと、押した瞬間に県も蔵元も入らない紐付けができる）。
   * 県と蔵元の辿り方は初期値と同じ経路を通す（`銘柄 → 蔵元 → エリア`）。
   */
  const recentChips = useMemo<PickedBrand[]>(() => {
    const chips: PickedBrand[] = []
    for (const entry of recentBrands) {
      const brand = lookups.brandById.get(entry.brandId)
      if (brand === undefined) continue
      const brewery = lookups.breweryById.get(brand.breweryId)
      chips.push({
        brand,
        prefecture:
          brewery === undefined ? null : (lookups.areaNameById.get(brewery.areaId) ?? null),
        breweryName: brewery?.name ?? null,
      })
    }
    return chips
  }, [recentBrands, lookups])

  function handlePick(hit: PickedBrand) {
    setLink({
      brandId: hit.brand.id,
      brandName: hit.brand.name,
      prefecture: hit.prefecture,
      breweryName: hit.breweryName,
      origin: 'picked',
    })
    setLinkCleared(false)
    if (keepsOwnLabel(label, hit.brand.name)) return
    // **`handleLabelChange` ではなく `setBrandLabel` を呼ぶ。** あちらは表記を変えたら
    // 紐付けを外すので、いま選んだばかりの紐付けが消える
    setBrandLabel(hit.brand.name)
  }

  function clearLink() {
    setLink(null)
    setLinkCleared(false)
  }

  /**
   * 写真から読めたスペック語をスペック欄に入れる。**押されたときだけ呼ばれる**(自動で書かない)。
   * 既に打ってある内容は消さずに後ろへ足す — 同じ語を2度押しても重ならないようにする。
   */
  function applySpecTerms(text: string) {
    setSpec((current) => {
      const base = current.trim()
      if (base === '') return text
      if (base.includes(text)) return base
      return `${base} ${text}`
    })
  }

  function handleDateChange(next: string) {
    setDrankOn(next)
    // 直した瞬間に注意を下げる(直したのに赤いまま、を作らない)
    if (next !== '') setDateError(null)
  }

  /**
   * 変換確定の Enter が form の暗黙送信になるのを止める(B98)。
   *
   * `BrandSuggest` は自分の入力欄でこれを押さえていた(「打ちかけの記録が保存される」と
   * 名指しでコメントにも書いてある)が、**同じ form の中のスペック・場所・日付3欄には
   * キーハンドラが無かった**。単一行 input の Enter は HTML の暗黙送信仕様でそのまま
   * `handleSubmit` に届き、必須は日付だけで既定が今日なので**送信は成立する** —
   * 評価もメモも写真も入っていない記録が保存されてフォームが閉じる。本人は保存を
   * 押していないので何が起きたか分からない。
   *
   * **止めるのは変換中の Enter だけ。** 素の Enter による送信は HTML の既定の挙動で、
   * 打ち終えた人が最短で保存できる道でもあるので殺さない。
   *
   * `textarea`(メモ)は Enter が改行なので暗黙送信に化けない。除外は要らないが、
   * どのみち `isComposing` のときしか止めないので害も無い。
   */
  function guardImplicitSubmit(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Enter') return
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      event.preventDefault()
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    if (photoBusy) {
      // 生成中に保存すると写真なしで保存が通る(「付けたのに付いていない」の無音の失敗)
      setFormError('写真をサムネイルにしている途中。処理が終わってから保存する。')
      return
    }
    if (drankOn === '') {
      // 日付だけが必須。ここで「今日」に補正すると本人が意図しない日付が黙って入る
      setDateError('日付が成立していないので保存できない。年4桁・月・日を入れる。')
      setFormError(null)
      // **理由の在る場所まで画面を送る**(B104)。日付欄はフォームの最上部で、保存ボタンは
      // 下端に固定されている(B132)。下まで入力した状態だと理由が画面の外に出て、
      // 「押しても何も起きない」ように見える。
      // `scrollIntoView` は jsdom に無いので optional call(下の一覧と同じ手)
      dateRef.current?.scrollIntoView?.({ block: 'start' })
      return
    }
    setDateError(null)
    setFormError(null)
    const draft: RecordDraft = {
      drankOn,
      brandLabel: label,
      sakenowaBrandId: resolved.brandId,
      brandName: resolved.brandName,
      linkStatus: resolved.status,
      prefecture: resolved.prefecture,
      spec: spec.trim(),
      rating,
      place: place.trim(),
      note: note.trim(),
      thumbnail,
    }
    setSubmitting(true)
    void Promise.resolve(onSubmit(draft)).then(
      () => {
        setSubmitting(false)
        // **保存が通った時点で退避は要らない。** 残すと次に開いたとき、既に保存済みの
        // 内容を「書きかけが残っている」と勧めることになる
        draftStore.clear()
      },
      (cause: unknown) => {
        setSubmitting(false)
        setFormError(`保存できなかった — ${describeError(cause)}`)
      },
    )
  }

  /**
   * 閉じる要求への応答。**閉じなかったら `false` を返す**(B81)。
   *
   * 戻るボタン経由のときは Overlay が積んだ履歴エントリが既に消費されているので、ここで
   * 閉じないなら Overlay に積み直させないと、破棄確認が同じ深さに乗って無限に出直す。
   */
  function requestClose(): boolean {
    if (submitting) return false
    // 入力があるまま閉じると打った内容が消える。OS の confirm() は使わない(ルール5)
    if (dirty) {
      setDiscarding(true)
      return false
    }
    onCancel()
    return true
  }

  return (
    <Overlay
      title={record === null ? '記録を追加' : '記録を編集'}
      onClose={requestClose}
      // **保存はスクロールさせない**(B132)。本文の末尾に置くと最初の画面に入らず、
      // 銘柄と評価だけの最短の記録でも毎回、使わない欄を越えて下まで送ることになる。
      // `form` の外に出るので `form={formId}` で結ぶ — Enter での送信もこの結び付きで成り立つ
      footer={
        <>
          {formError !== null && (
            <p role="alert" className="mb-2 text-xs leading-relaxed text-notice-ink">
              {formError}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <button
              type="submit"
              form={formId}
              disabled={submitting}
              className="min-h-11 min-w-32 flex-1 whitespace-nowrap rounded border border-ink bg-ink px-5 text-sm font-medium text-ink-inverted disabled:opacity-50"
            >
              {submitting ? '保存している' : '保存'}
            </button>
            <button
              type="button"
              onClick={requestClose}
              disabled={submitting}
              className="min-h-11 whitespace-nowrap rounded border border-line-strong px-4 text-sm text-ink-muted disabled:opacity-50"
            >
              取消
            </button>
            <p className="whitespace-nowrap text-xs text-ink-faint">必須は日付だけ。</p>
          </div>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={handleSubmit}
        onKeyDown={guardImplicitSubmit}
        className="flex flex-col gap-4 px-4 py-4"
      >
        {/* **勧めるだけで、押されるまで本文に入れない**(B88)。開いた瞬間に流し込むと、
            新規作成を始めたつもりの人に前回の書きかけが混ざる(しかも `dirty` が立つので
            閉じるときに破棄の確認まで出る)。いつのものかを添えて本人に選ばせる */}
        {offered !== null && (
          <div className="rounded border border-notice-line bg-notice-surface px-3 py-2">
            <p className="text-xs leading-relaxed text-notice-ink">
              {`保存しないまま閉じた書きかけが残っている（${formatSavedAt(offered.savedAt)}）。`}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" onClick={restoreDraft} className={QUIET_BUTTON}>
                書きかけを戻す
              </button>
              <button type="button" onClick={discardDraft} className={QUIET_BUTTON}>
                破棄する
              </button>
            </div>
          </div>
        )}

        <div ref={dateRef}>
          <DateInput
            value={drankOn}
            onChange={handleDateChange}
            today={today}
            errorMessage={dateError}
          />
        </div>

        <div className="min-w-0">
          <BrandSuggest
            value={brandLabel}
            onChange={handleLabelChange}
            onPick={handlePick}
            suggest={lookups.suggest}
          />

          {/* **最近飲んだ銘柄。押すと打たずに紐付く。** 新規で、まだ選んでいないときだけ出す
              （編集中に出すと、直そうとして開いた紐付けを1タップで別の銘柄にしてしまう） */}
          {record === null && link === null && recentChips.length > 0 && (
            <div className="mt-2">
              <p className="text-xs text-ink-muted">最近飲んだ銘柄</p>
              {/* 対で折り返しを直す: 行に flex-wrap + gap-y、原子ラベル(銘柄名)に nowrap */}
              <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1.5">
                {recentChips.map((chip) => (
                  <button
                    key={chip.brand.id}
                    type="button"
                    onClick={() => handlePick(chip)}
                    className="whitespace-nowrap rounded-full border border-line-strong bg-surface-raised px-2.5 py-1 text-xs text-ink"
                  >
                    {chip.brand.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* **打たずに選ぶ道。** 検索は銘柄名の字か読みを知っている前提。かなは引けるが(B68)、
              漢字1字ごとの読みから組むので当たらない銘柄があり、ローマ字では引けない。
              ラベルから確実に読めるのは蔵元名と都道府県なので、
              そこから辿れる経路を1本置く。選んだ先は同じ `handlePick`。
              **編集中でも出す** — 最短3タップなので、最近飲んだ銘柄のチップのような誤爆が無い */}
          <div ref={browseRef}>
            <BrandBrowser
              browse={lookups.browse}
              onPick={handlePick}
              open={browseOpen}
              onOpenChange={setBrowseOpen}
              pickedBrandId={link?.brandId ?? null}
              disabled={submitting}
            />
          </div>

          {/* 保存したら何になるかを**先に**見せる。バッジと説明は linkStatus.ts の1箇所から引く。
              **新規でまだ選んでいない間だけは1行にする**(B132) — あの説明は保存済みの記録の
              状態を言う文なので、何も打っていないのに「判読できていない」、候補が並んでいる
              最中に「該当が無い」と読めていた。失敗ではなく、まだ選んでいないだけ */}
          {record === null && link === null ? (
            <div className="mt-2 text-xs leading-relaxed text-ink-muted">
              <p>
                {label === ''
                  ? '銘柄は選ばなくても保存できる。'
                  : '候補から選ぶと県・蔵元・フレーバーが入る。このまま保存すると未紐付けになる。'}
              </p>
              {linkCleared && <LinkClearedNote />}
            </div>
          ) : (
            <div className="mt-2 rounded border border-line bg-surface px-2.5 py-2">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <LinkStatusBadge status={resolved.status} />
                <p className="min-w-0 text-xs leading-relaxed text-ink-muted">{badge.help}</p>
              </div>

              {link === null ? (
                <p className="mt-1.5 text-xs leading-relaxed text-ink-faint">
                  候補から選ぶと都道府県・蔵元・フレーバー6軸が入る。選ばなくても保存できる（推定では埋めない）。
                </p>
              ) : (
                <>
                  <dl className="mt-1.5 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                    <Field label="銘柄">
                      {link.brandName ?? (
                        <span className="text-notice-ink">
                          さけのわのマスタに無い銘柄ID {link.brandId}
                        </span>
                      )}
                    </Field>
                    <Field label="都道府県">{link.prefecture ?? <Absent />}</Field>
                    <Field label="蔵元">{link.breweryName ?? <Absent />}</Field>
                  </dl>
                  <Flavor chart={chart} />
                  <button type="button" onClick={clearLink} className={`mt-2 ${QUIET_BUTTON}`}>
                    紐付けを外す
                  </button>
                </>
              )}

              {linkCleared && link === null && <LinkClearedNote />}
            </div>
          )}
        </div>

        <div className="min-w-0">
          <label htmlFor={specId} className={LABEL}>
            スペック
          </label>
          <input
            id={specId}
            type="text"
            value={spec}
            onChange={(event) => setSpec(event.target.value)}
            placeholder="純米大吟醸 無濾過生原酒"
            className={TEXT_FIELD}
          />
        </div>

        <RatingInput value={rating} onChange={setRating} />

        <div className="min-w-0">
          <label htmlFor={placeId} className={LABEL}>
            場所・店名
          </label>
          <input
            id={placeId}
            type="text"
            value={place}
            onChange={(event) => setPlace(event.target.value)}
            placeholder="自宅"
            className={TEXT_FIELD}
          />
        </div>

        <div className="min-w-0">
          <label htmlFor={noteId} className={LABEL}>
            メモ
          </label>
          <textarea
            id={noteId}
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className={`${TEXT_FIELD} resize-y`}
          />
        </div>

        {/* 写真。生成・失敗案内・プレビューの始末は PhotoPicker が持つ(この画面に写しを作らない)。
         **`onBusyChange` を必ず受ける** — 生成中の保存を止めるのはフォーム側の責務。 */}
        <div className="min-w-0">
          <PhotoPicker
            value={thumbnail}
            onChange={setThumbnail}
            onBusyChange={setPhotoBusy}
            onSourceChange={setPhotoSource}
            disabled={submitting}
            resize={resizePhoto}
          />

          {/* OCR は**補助**。候補を出すだけで銘柄は決めない(選ばれた候補は上の銘柄欄と同じ
              `handlePick` に入る)。渡すのは原寸の元ファイルで、記録に保存するのは
              サムネイルのまま。写真を選び直せば `file` の参照が変わり、古い候補は捨てられる。 */}
          <OcrAssist
            file={photoSource}
            tables={tables}
            onPick={handlePick}
            onApplySpec={applySpecTerms}
            suggest={lookups.suggest}
            onBrowse={() => {
              setBrowseOpen(true)
              // 一覧は写真欄より上にあるので、開くだけだと画面に変化が無い。
              // **jsdom には `scrollIntoView` が無いので optional call**(素で呼ぶと TypeError)
              browseRef.current?.scrollIntoView?.({ block: 'start' })
            }}
            pickedBrandId={link?.brandId ?? null}
            savedPhotoOnly={thumbnail !== null}
            disabled={submitting}
            recognize={recognizePhoto}
          />
        </div>
      </form>

      {discarding && (
        <ConfirmDialog
          title="入力を破棄する"
          message="この画面で入れた内容は保存されない。退避してある書きかけも消す。"
          confirmLabel="破棄して閉じる"
          cancelLabel="入力に戻る"
          onConfirm={() => {
            // **本人が「破棄する」と言った内容を退避に残さない。** 残すと次に開いたとき
            // 捨てたはずの入力を勧めることになる
            draftStore.clear()
            onCancel()
          }}
          onCancel={() => setDiscarding(false)}
        />
      )}
    </Overlay>
  )
}

/** 表記を変えて紐付けが外れたことを言う。**無音で変えない**(ファイル冒頭の決定3) */
function LinkClearedNote() {
  return (
    <p className="mt-1.5 text-xs leading-relaxed text-notice-ink">
      表記を変えたので紐付けを外した（都道府県も空になる）。候補から選び直すか、そのまま未紐付けで保存する。
    </p>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="whitespace-nowrap text-ink-faint">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </>
  )
}

function Absent() {
  return <span className="text-ink-faint">記録なし</span>
}

/**
 * 選んだ銘柄のフレーバー6軸。**紐付け済み ≠ フレーバー取得済み**(3264件のうちチャートを持つのは
 * 1344件)なので、無いときは 0 で埋めずに「未取得」と言う。この節に数値を1つも出さない
 * (「未取得」の隣の数字は軸の値と読める。RecordDetail と同じ規則)。
 */
function Flavor({ chart }: { chart: FlavorChart | undefined }) {
  if (chart === undefined) {
    return (
      <p className="mt-1.5 text-xs leading-relaxed text-ink-faint">
        フレーバー未取得 —
        さけのわにこの銘柄のフレーバーデータが無い。紐付け自体は済んでいる。推定値では埋めない。
      </p>
    )
  }
  return (
    <>
      <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {FLAVOR_AXES.map(({ key, label }) => (
          <li key={key} className="whitespace-nowrap">
            <span className="text-ink-faint">{label}</span>{' '}
            <span className="text-ink">{chart[key]}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs leading-relaxed text-ink-faint">
        さけのわデータの6軸（各 0〜100）。銘柄に紐づく値で、本人の評価ではない。
      </p>
    </>
  )
}
