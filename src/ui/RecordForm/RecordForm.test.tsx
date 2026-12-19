// 記録フォームの約束を固定する: **銘柄を選ぶと県・蔵元・6軸が埋まる / 分からない記録も保存できる /
// 推定で埋めない / 由来(auto・alias)を編集で偽らない / 評価は未評価に戻せる / 日付は自作 /
// `key` を渡さないと state が持ち越される(既知事故を可視化する) / 写真の生成中は保存を止める。**
//
// リサイズ本体は `resizePhoto` で差し替える(canvas も createImageBitmap も jsdom に無い)。
// サジェストの照合は `createSuggester` の本物を通す(合成テーブル数件で組める)。
//
// データは全て合成。**実際の飲酒記録(日付と銘柄/県の対)はテストに書かない** —
// `data/seed/` は gitignore で、fixture に写すと public リポジトリに台帳が漏れる(`ledger:check`)。

import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  HEIC_ADVICE,
  ThumbnailError,
  type ThumbnailResult,
} from '../../lib/image/resize.ts'
import type {
  FlavorChart,
  SakeRecord,
  SakenowaArea,
  SakenowaBrand,
  SakenowaBrewery,
} from '../../domain/types.ts'
import type { OcrResult } from '../../lib/ocr/recognize.ts'
import { RecordForm, type DraftStore, type RecordDraft, type RecordFormTables } from './RecordForm.tsx'
import type { FormDraft } from '../../store/draft.ts'
import type { LabelRecognizer } from '../OcrAssist/OcrAssist.tsx'
import type { PhotoResizer } from '../PhotoPicker/PhotoPicker.tsx'

// ---------------------------------------------------------------------------
// 合成データ
// ---------------------------------------------------------------------------

const TODAY = '2020-02-03'

const AREAS: readonly SakenowaArea[] = [
  { id: 0, name: 'その他' },
  { id: 41, name: '甲県' },
  { id: 42, name: '乙県' },
]

const BREWERIES: readonly SakenowaBrewery[] = [
  { id: 800001, name: '架空酒造', areaId: 41 },
  { id: 800002, name: '二号酒造', areaId: 42 },
]

/** 同名2件。県と蔵元でしか選び分けられない(実データの同名4件と同じ形) */
const BRAND_A: SakenowaBrand = { id: 900001, name: 'カクウ', breweryId: 800001 }
const BRAND_B: SakenowaBrand = { id: 900002, name: 'カクウ', breweryId: 800002 }
/** チャートを持たない銘柄(紐付け済み ≠ フレーバー取得済み) */
const BRAND_C: SakenowaBrand = { id: 900003, name: 'ホシ', breweryId: 800001 }

/** 6軸の値は互いに異なり、日付・評価と重ならない2桁にしてある */
const CHART: FlavorChart = { brandId: BRAND_A.id, f1: 72, f2: 64, f3: 31, f4: 58, f5: 43, f6: 66 }
const CHART_VALUES = ['72', '64', '31', '58', '43', '66']
const AXIS_LABELS = ['華やか', '芳醇', '重厚', '穏やか', 'ドライ', '軽快']

const TABLES: RecordFormTables = {
  brands: [BRAND_A, BRAND_B, BRAND_C],
  breweries: BREWERIES,
  areas: AREAS,
  flavorCharts: [CHART, { brandId: BRAND_B.id, f1: 10, f2: 20, f3: 30, f4: 40, f5: 50, f6: 60 }],
}

function makeRecord(over: Partial<SakeRecord> = {}): SakeRecord {
  return {
    id: 'record-1',
    drankOn: '2020-01-05',
    brandLabel: 'かくう',
    sakenowaBrandId: BRAND_A.id,
    brandName: 'カクウ',
    linkStatus: 'auto',
    prefecture: '甲県',
    spec: '純米',
    rating: null,
    place: '甲店',
    note: '',
    thumbnail: null,
    sourceNo: null,
    createdAt: '2020-01-05T00:00:00.000Z',
    updatedAt: '2020-01-05T00:00:00.000Z',
    ...over,
  }
}

/** 新規で「日付だけ」を保存したときの下書き。各テストは差分だけを書く */
function draft(over: Partial<RecordDraft> = {}): RecordDraft {
  return {
    drankOn: TODAY,
    brandLabel: '',
    sakenowaBrandId: null,
    brandName: null,
    linkStatus: 'unknown',
    prefecture: null,
    spec: '',
    rating: null,
    place: '',
    note: '',
    thumbnail: null,
    ...over,
  }
}

/** 保存形のサムネイル。**Blob ではなくバイト列**(B72) */
function jpeg(bytes: number): ArrayBuffer {
  return new ArrayBuffer(bytes)
}

function thumbnail(over: Partial<ThumbnailResult> = {}): ThumbnailResult {
  const bytes = over.bytes ?? 38912
  return { data: jpeg(bytes), width: 400, height: 533, bytes, quality: 0.82, ...over }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type FormOptions = {
  record?: SakeRecord | null
  recentBrands?: readonly { brandId: number; brandName: string | null; lastDrankOn: string }[]
  onSubmit?: (input: RecordDraft) => void | Promise<void>
  onCancel?: () => void
  resizePhoto?: PhotoResizer
  recognizePhoto?: LabelRecognizer
  today?: string
  savedDraft?: FormDraft | null
  draftStore?: DraftStore
}

function renderForm({
  record = null,
  recentBrands = [],
  onSubmit,
  onCancel,
  resizePhoto,
  recognizePhoto,
  today,
  savedDraft = null,
  draftStore,
}: FormOptions = {}) {
  return render(
    <RecordForm
      record={record}
      tables={TABLES}
      recentBrands={recentBrands}
      today={today ?? TODAY}
      onSubmit={onSubmit ?? (() => undefined)}
      onCancel={onCancel ?? (() => undefined)}
      resizePhoto={resizePhoto}
      recognizePhoto={recognizePhoto}
      savedDraft={savedDraft}
      // **既定で退避しない。** 置かないと既定の口(IndexedDB)を叩き、jsdom で回らなくなる
      draftStore={draftStore ?? { save: () => undefined, clear: () => undefined }}
    />,
  )
}

function brandField(): HTMLElement {
  return screen.getByRole('combobox')
}

function save(): HTMLElement {
  return screen.getByRole('button', { name: '保存' })
}

function firstArg(mock: ReturnType<typeof vi.fn>): RecordDraft {
  return mock.mock.calls[0][0] as RecordDraft
}

/** 銘柄を打って候補から選ぶ(見出し機能の最短経路) */
async function pickBrand(user: ReturnType<typeof userEvent.setup>, query: string, index = 0) {
  await user.type(brandField(), query)
  await user.click(screen.getAllByRole('option')[index])
}

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------

describe('銘柄の紐付け', () => {
  it('候補から選ぶと県・蔵元・フレーバー6軸が埋まり、manual で保存される', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await pickBrand(user, 'カクウ')

    // A7 / e2e手順13: 選んだだけで県・蔵元・6軸が入る
    expect(screen.getByText('甲県')).toBeInTheDocument()
    expect(screen.getByText('架空酒造')).toBeInTheDocument()
    for (const label of AXIS_LABELS) expect(screen.getByText(label)).toBeInTheDocument()
    for (const value of CHART_VALUES) expect(screen.getByText(value)).toBeInTheDocument()
    // 本人が選んだ紐付けは「手動」(バッジ表は linkStatus.ts の1箇所から引く)
    expect(screen.getByText('手動')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '評価 4' }))
    await user.type(screen.getByLabelText('場所・店名'), '自宅')
    await user.click(save())

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      draft({
        brandLabel: 'カクウ',
        sakenowaBrandId: BRAND_A.id,
        brandName: 'カクウ',
        linkStatus: 'manual',
        prefecture: '甲県',
        rating: 4,
        place: '自宅',
      }),
    )
  })

  // **打った文字は検索語であって表記ではない。** 実機で報告された症状:
  // かなで探して候補を押しても入力欄が `きど` のまま残り、保存すると記録の表記が
  // `きど` で固定されて、一覧に「記録の表記: きど」が一生付いて回る。
  // 見分けは `keepsOwnLabel`(正規化してどちらかがどちらかを含むか)の1点。
  it('銘柄名と字が重ならない検索語は、選んだ銘柄名で置き換える', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    // 打っても候補が出ない文字列(= 検索語として空振りした状態)から一覧で確定する。
    // 合成テーブルは読みを持たないので、かな検索の代わりにこの経路で同じ形を作る
    await user.type(brandField(), 'ヨミデシカアタラナイゴ')
    await user.click(screen.getByRole('button', { name: '一覧から選ぶ' }))
    await user.click(screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' }))
    await user.click(screen.getByRole('button', { name: '架空酒造 の銘柄を出す（2件）' }))
    await user.click(screen.getByRole('button', { name: 'カクウ を銘柄にする' }))

    expect(brandField()).toHaveValue('カクウ')
    await user.click(save())
    // 「記録の表記」が付かない = 銘柄名と同じ
    expect(firstArg(onSubmit).brandLabel).toBe('カクウ')
  })

  // 台帳の `会津宮泉`(⊇`宮泉`) や `日高見(平孝酒造)` のような**本人が書いた表記**は潰さない
  it('銘柄名を含む表記は本人の表記として残す', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.type(brandField(), 'カクウノサケ')
    await user.click(screen.getByRole('button', { name: '一覧から選ぶ' }))
    await user.click(screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' }))
    await user.click(screen.getByRole('button', { name: '架空酒造 の銘柄を出す（2件）' }))
    await user.click(screen.getByRole('button', { name: 'カクウ を銘柄にする' }))

    expect(brandField()).toHaveValue('カクウノサケ')
    await user.click(save())
    const submitted = firstArg(onSubmit)
    expect(submitted.brandLabel).toBe('カクウノサケ')
    // 表記を残しても紐付けは消えない(handlePick は handleLabelChange を通さない)
    expect(submitted.sakenowaBrandId).toBe(BRAND_A.id)
  })

  it('同名の候補は県で選び分けられる（2件目を選ぶと乙県が入る）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await pickBrand(user, 'カクウ', 1)
    await user.click(save())

    const submitted = firstArg(onSubmit)
    expect(submitted.sakenowaBrandId).toBe(BRAND_B.id)
    expect(submitted.prefecture).toBe('乙県')
  })

  it('銘柄が分からない記録は日付だけで保存できる（unknown のまま）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.click(save())

    // 必須は日付だけ。銘柄なしでも「静かに保存されない」ことがない
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(draft())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('銘柄名を打っただけ（候補未選択）なら unlinked で、県も6軸も埋めない', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.type(brandField(), 'カクウ')
    // 候補リストを閉じてから見る(リストの行にも県名が出るので混ざらないようにする)
    await user.keyboard('{Escape}')

    expect(screen.getByText(/このまま保存すると未紐付けになる/)).toBeInTheDocument()
    // **推定で埋めない**: 名前が一致していてもフレーバーも蔵元も出さない
    for (const value of CHART_VALUES) expect(screen.queryByText(value)).toBeNull()
    expect(screen.queryByText('架空酒造')).toBeNull()

    await user.click(save())

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      draft({ brandLabel: 'カクウ', linkStatus: 'unlinked' }),
    )
  })

  it('チャートが無い銘柄は「フレーバー未取得」と言う（紐付け済み ≠ 取得済み）', async () => {
    const user = userEvent.setup()
    renderForm()

    await pickBrand(user, 'ホシ')

    expect(screen.getByText(/フレーバー未取得/)).toBeInTheDocument()
    for (const value of CHART_VALUES) expect(screen.queryByText(value)).toBeNull()
  })

  it('auto の記録を編集して場所だけ直しても、由来は auto のまま', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ record: makeRecord({ linkStatus: 'auto' }), onSubmit })

    // 機械が当てた紐付けは編集画面でもそのまま見える
    expect(screen.getByText('自動')).toBeInTheDocument()
    expect(screen.getByText('甲県')).toBeInTheDocument()

    await user.type(screen.getByLabelText('場所・店名'), '（二次会）')
    await user.click(save())

    const submitted = firstArg(onSubmit)
    // ここが 'manual' になると「機械が当てた」という由来の記録が壊れる
    expect(submitted.linkStatus).toBe('auto')
    expect(submitted.sakenowaBrandId).toBe(BRAND_A.id)
    expect(submitted.prefecture).toBe('甲県')
    expect(submitted.place).toBe('甲店（二次会）')
  })

  it('alias の記録も同じく由来を保つ', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ record: makeRecord({ linkStatus: 'alias' }), onSubmit })

    expect(screen.getByText('別名')).toBeInTheDocument()
    await user.click(save())

    expect(firstArg(onSubmit).linkStatus).toBe('alias')
  })

  it('保存済みの表記に余分な空白があっても、開いただけで「手動」に化けない', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    // 空白付きの表記は実際に入り得る: ログのパーサは全セルを trim するが、
    // バックアップ JSON の取り込みは型しか見ない(`domain/backupSchema.ts`)
    renderForm({ record: makeRecord({ brandLabel: 'かくう ', linkStatus: 'auto' }), onSubmit })

    // 銘柄欄に触っていないので由来は `auto` のまま。ここが「手動」になると、
    // 本人が下していない判断を本人の判断として記録することになる(決定2の違反)
    expect(screen.getByText('自動')).toBeInTheDocument()
    expect(screen.queryByText('手動')).toBeNull()

    await user.type(screen.getByLabelText('場所・店名'), '（二次会）')
    await user.click(save())

    const submitted = firstArg(onSubmit)
    expect(submitted.linkStatus).toBe('auto')
    expect(submitted.brandLabel).toBe('かくう')
  })

  it('表記に余分な空白がある未紐付けの記録は、開いて保存しても県を落とさない', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({
      record: makeRecord({
        brandLabel: 'かくう ',
        sakenowaBrandId: null,
        brandName: null,
        linkStatus: 'unlinked',
        prefecture: '甲県',
      }),
      onSubmit,
    })

    await user.click(save())

    const submitted = firstArg(onSubmit)
    // 触っていない = 何も判断していないので、ログ由来の `unlinked` と県をそのまま残す
    expect(submitted.linkStatus).toBe('unlinked')
    expect(submitted.prefecture).toBe('甲県')
  })

  it('表記を変えたら紐付けを外し、外したことを画面に出す', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ record: makeRecord(), onSubmit })

    await user.clear(brandField())
    await user.type(brandField(), 'ホシ')
    await user.keyboard('{Escape}')

    // 無音で変えない(銘柄名と紐付け先が食い違った行を黙って作らない)
    expect(screen.getByText(/表記を変えたので紐付けを外した/)).toBeInTheDocument()
    expect(screen.getByText('未紐付け')).toBeInTheDocument()

    await user.click(save())

    const submitted = firstArg(onSubmit)
    expect(submitted.sakenowaBrandId).toBeNull()
    expect(submitted.brandName).toBeNull()
    expect(submitted.linkStatus).toBe('unlinked')
    // 前の銘柄の県を残さない
    expect(submitted.prefecture).toBeNull()
  })

  it('「紐付けを外す」で unlinked のまま残せる（アプリが代替紐付けを決めない）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ record: makeRecord(), onSubmit })

    await user.click(screen.getByRole('button', { name: '紐付けを外す' }))

    expect(screen.getByText('未紐付け')).toBeInTheDocument()
    expect(screen.queryByText('架空酒造')).toBeNull()

    await user.click(save())

    const submitted = firstArg(onSubmit)
    expect(submitted.sakenowaBrandId).toBeNull()
    expect(submitted.linkStatus).toBe('unlinked')
    // 本人の表記は原本なので消さない
    expect(submitted.brandLabel).toBe('かくう')
  })

  it('記録に県が無い紐付け済みは、銘柄から辿った県を出して保存する', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({
      record: makeRecord({ sakenowaBrandId: BRAND_B.id, prefecture: null }),
      onSubmit,
    })

    // 紐付け先が確定している銘柄の県。候補から選び直したときに入る値と同じ経路(推定ではない)
    expect(screen.getByText('乙県')).toBeInTheDocument()
    await user.click(save())

    expect(firstArg(onSubmit).prefecture).toBe('乙県')
  })

  it('マスタから消えた銘柄IDでも表示を落とさず、それが分かるように書く', async () => {
    renderForm({ record: makeRecord({ sakenowaBrandId: 999999, brandName: null }) })

    expect(screen.getByText(/さけのわのマスタに無い銘柄ID 999999/)).toBeInTheDocument()
  })
})

describe('評価', () => {
  it('付けた評価を未評価に戻せる（押し直しと専用ボタンの両方）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    expect(screen.getByText('未評価')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '評価 4' }))
    expect(screen.getByText('4 / 5')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '評価 4' })).toHaveAttribute('aria-pressed', 'true')

    // 同じ数字を押し直すと未評価に戻る
    await user.click(screen.getByRole('button', { name: '評価 4' }))
    expect(screen.getByText('未評価')).toBeInTheDocument()

    // 専用ボタンでも戻せる(トグルだけでは戻せると気付けない)
    await user.click(screen.getByRole('button', { name: '評価 3' }))
    await user.click(screen.getByRole('button', { name: '未評価に戻す' }))
    expect(screen.getByText('未評価')).toBeInTheDocument()

    await user.click(save())
    expect(firstArg(onSubmit).rating).toBeNull()
  })

  it('0 のボタンは無い（未評価は 0 点ではない）', () => {
    renderForm()
    expect(screen.queryByRole('button', { name: '評価 0' })).toBeNull()
  })
})

describe('日付', () => {
  it('既定は今日で、そのまま保存できる', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    expect(screen.getByLabelText('年')).toHaveValue('2020')
    expect(screen.getByLabelText('月')).toHaveValue('2')
    expect(screen.getByLabelText('日')).toHaveValue('3')

    await user.click(save())
    expect(firstArg(onSubmit).drankOn).toBe(TODAY)
  })

  it('OS 既定の日付入力・セレクトを使わない', () => {
    renderForm()
    expect(document.querySelectorAll('input[type="date"]')).toHaveLength(0)
    expect(document.querySelectorAll('select')).toHaveLength(0)
  })

  it('成立していない日付では保存せず、日付欄の隣で理由を言う', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.clear(screen.getByLabelText('月'))
    // **打っている間は出さない**(B114)。月日を消して打ち直すたびに否定が出入りすると、
    // そのつど下のレイアウトが上下する(`BrandSuggest` の「変換中は該当なしを出さない」と同型)
    expect(screen.queryByText(/日付になっていない/)).toBeNull()
    // 欄から欄へ移る間は出さない(年→月→日は1つの入力)
    await user.tab()
    expect(screen.queryByText(/日付になっていない/)).toBeNull()
    // 行から離れたら言う。保存を押せば必ず離れるので、押す前に必ず目に入る
    await user.tab()
    expect(screen.getByText(/日付になっていない/)).toBeInTheDocument()

    await user.click(save())

    expect(onSubmit).not.toHaveBeenCalled()
    // **近い日付に補正しない**(本人が意図しない日付が黙って保存されるのが最悪)
    expect(screen.getByText(/日付が成立していないので保存できない/)).toBeInTheDocument()

    await user.type(screen.getByLabelText('月'), '2')
    expect(screen.queryByText(/日付が成立していないので保存できない/)).toBeNull()
    await user.click(save())
    expect(firstArg(onSubmit).drankOn).toBe(TODAY)
  })

  it('実在しない日付は保存しない（2月30日を3月2日に繰り上げない）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.clear(screen.getByLabelText('日'))
    await user.type(screen.getByLabelText('日'), '30')
    await user.click(save())

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('未来日付は注意だけ出して保存できる（時計ずれで正しい記録を止めない）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.click(screen.getByRole('button', { name: '翌日' }))

    expect(screen.getByText(/今日より後の日付/)).toBeInTheDocument()
    await user.click(save())
    expect(firstArg(onSubmit).drankOn).toBe('2020-02-04')
  })

  it('前日・今日のボタンで動かせる', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.click(screen.getByRole('button', { name: '前日' }))
    expect(screen.getByLabelText('日')).toHaveValue('2')
    await user.click(screen.getByRole('button', { name: '前日' }))
    expect(screen.getByLabelText('月')).toHaveValue('2')
    expect(screen.getByLabelText('日')).toHaveValue('1')

    await user.click(screen.getByRole('button', { name: '今日' }))
    await user.click(save())
    expect(firstArg(onSubmit).drankOn).toBe(TODAY)
  })

  it('IME の全角数字を受ける（打てているのに入らない、を作らない）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    await user.clear(screen.getByLabelText('年'))
    await user.type(screen.getByLabelText('年'), '２０２１')

    expect(screen.getByLabelText('年')).toHaveValue('2021')
    await user.click(save())
    expect(firstArg(onSubmit).drankOn).toBe('2021-02-03')
  })
})

describe('写真', () => {
  it('作れたサムネイルが下書きに入る', async () => {
    const user = userEvent.setup()
    const made = thumbnail()
    const onSubmit = vi.fn()
    renderForm({ onSubmit, resizePhoto: vi.fn<PhotoResizer>().mockResolvedValue(made) })

    await user.upload(screen.getByLabelText('写真'), new File(['bytes'], 'p.jpg', { type: 'image/jpeg' }))
    // A8 の証拠(文言の出所は PhotoPicker 側)
    expect(await screen.findByText('サムネイル 38KB / 400×533')).toBeInTheDocument()

    await user.click(save())
    expect(firstArg(onSubmit).thumbnail).toBe(made.data)
  })

  it('生成中は保存を止める（写真なしで保存が通ると無音の取りこぼしになる）', async () => {
    const user = userEvent.setup()
    const pending = deferred<ThumbnailResult>()
    const onSubmit = vi.fn()
    renderForm({ onSubmit, resizePhoto: vi.fn<PhotoResizer>().mockReturnValue(pending.promise) })

    await user.upload(screen.getByLabelText('写真'), new File(['bytes'], 'big.jpg', { type: 'image/jpeg' }))
    await user.click(save())

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(/写真をサムネイルにしている途中/)).toBeInTheDocument()

    const made = thumbnail()
    pending.resolve(made)
    expect(await screen.findByText('サムネイル 38KB / 400×533')).toBeInTheDocument()

    await user.click(save())
    expect(firstArg(onSubmit).thumbnail).toBe(made.data)
  })

  it('失敗しても付いている写真を落とさず、文言は resize.ts のものをそのまま出す', async () => {
    const user = userEvent.setup()
    const existing = jpeg(20480)
    const onSubmit = vi.fn()
    renderForm({
      record: makeRecord({ thumbnail: existing }),
      onSubmit,
      resizePhoto: vi.fn<PhotoResizer>().mockRejectedValue(new ThumbnailError('heic', HEIC_ADVICE)),
    })

    await user.upload(
      screen.getByLabelText('写真'),
      new File(['bytes'], 'IMG_0001.HEIC', { type: 'image/heic' }),
    )

    // 文言の出所は resize.ts の1箇所。フォームは写しを持たない
    expect(await screen.findByText(HEIC_ADVICE)).toBeInTheDocument()

    await user.click(save())
    // 1回の失敗で既存の写真を失わせない
    expect(firstArg(onSubmit).thumbnail).toBe(existing)
  })
})

// ---------------------------------------------------------------------------
// OCR 補助(A?): **候補を出すだけで銘柄は決めない。**
// 認識そのものの検証は src/ui/OcrAssist/OcrAssist.test.tsx。ここで見るのは
// 「フォームの既存の経路(県・蔵元・6軸・スペック欄)に正しく合流しているか」だけ。
// ---------------------------------------------------------------------------

/**
 * OCR の読み取り。**綴りどおりに読めた形**にしてある — `カクウ` はかなだけの銘柄名なので、
 * 1字の誤読(`カ` → `力`)からは候補にしない(B50 で入れた門)。誤読から部分一致で候補を出す
 * 経路は OcrAssist.test.tsx が漢字を含む合成銘柄で見ている。ここで見るのは合流だけ
 */
const MISREAD = 'カクウ'

function ocrReads(text: string) {
  const results: OcrResult[] = [{ text, confidence: 38, source: 'horizontal' }]
  return vi.fn<LabelRecognizer>().mockResolvedValue(results)
}

/** 写真を1枚付ける(OCR の導線は原本があるときだけ出る) */
async function attachPhoto(user: ReturnType<typeof userEvent.setup>, name = 'label.jpg') {
  await user.upload(screen.getByLabelText('写真'), new File(['bytes'], name, { type: 'image/jpeg' }))
  await screen.findByText('サムネイル 38KB / 400×533')
}

function ocrButton(): HTMLElement {
  return screen.getByRole('button', { name: '写真から銘柄を探す' })
}

describe('写真から銘柄を探す（OCR 補助）', () => {
  it('写真が無いうちは導線を出さない', () => {
    renderForm()
    expect(screen.queryByRole('button', { name: '写真から銘柄を探す' })).toBeNull()
  })

  it('写真を選んでも押すまで走らせない', async () => {
    const user = userEvent.setup()
    const recognizePhoto = ocrReads(MISREAD)
    renderForm({
      resizePhoto: vi.fn<PhotoResizer>().mockResolvedValue(thumbnail()),
      recognizePhoto,
    })

    await attachPhoto(user)

    // 数秒かかる処理を、写真を選んだだけで勝手に始めない
    expect(recognizePhoto).not.toHaveBeenCalled()
    expect(ocrButton()).toBeInTheDocument()
  })

  it('候補を選ぶと県・蔵元・6軸が埋まり、手動の紐付けとして保存される', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({
      onSubmit,
      resizePhoto: vi.fn<PhotoResizer>().mockResolvedValue(thumbnail()),
      recognizePhoto: ocrReads(MISREAD),
    })

    await attachPhoto(user)
    await user.click(ocrButton())

    // 同名2件はどちらも候補に出る(県と蔵元で選び分ける)。得点が同じなら銘柄ID昇順
    const rows = await screen.findAllByRole('button', { name: 'カクウ を銘柄にする' })
    expect(rows).toHaveLength(2)

    await user.click(rows[0])

    // **既存の経路に合流している**: 手で選んだときと同じく6軸まで入る
    for (const value of CHART_VALUES) expect(screen.getByText(value)).toBeInTheDocument()
    expect(screen.getByText('手動')).toBeInTheDocument()
    // 何を入れたのかが写真の欄でも分かる(銘柄欄は画面の上にある)
    expect(screen.getByText('銘柄欄に入れた')).toBeInTheDocument()

    await user.click(save())

    const submitted = firstArg(onSubmit)
    expect(submitted.sakenowaBrandId).toBe(BRAND_A.id)
    expect(submitted.brandName).toBe('カクウ')
    // 銘柄欄が空のまま選んだときは銘柄名が入る(手で選んだときと同じ規則)
    expect(submitted.brandLabel).toBe('カクウ')
    expect(submitted.linkStatus).toBe('manual')
    expect(submitted.prefecture).toBe('甲県')
  })

  it('絞れなかったら候補を0件にして、手で選ぶ経路をそのまま使わせる', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({
      onSubmit,
      resizePhoto: vi.fn<PhotoResizer>().mockResolvedValue(thumbnail()),
      // どの銘柄とも1文字も共有しない読み取り
      recognizePhoto: ocrReads('モヤ'),
    })

    await attachPhoto(user)
    await user.click(ocrButton())

    expect(await screen.findByText(/銘柄を読み取れなかった。手で選ぶ。/)).toBeInTheDocument()
    // **もっともらしい別銘柄を出さない**
    expect(screen.queryAllByRole('button', { name: /を銘柄にする$/ })).toHaveLength(0)
    // 紐付けは何も起きていない(推定で埋めない)
    expect(screen.getByText('銘柄は選ばなくても保存できる。')).toBeInTheDocument()

    // 手で選ぶ経路は生きている(OCR が外れたときのコストがゼロ)
    await pickBrand(user, 'ホシ')
    await user.click(save())

    const submitted = firstArg(onSubmit)
    expect(submitted.sakenowaBrandId).toBe(BRAND_C.id)
    expect(submitted.linkStatus).toBe('manual')
  })

  it('スペックとして読んだ語は、押すまでスペック欄に書き込まない', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({
      onSubmit,
      resizePhoto: vi.fn<PhotoResizer>().mockResolvedValue(thumbnail()),
      recognizePhoto: ocrReads('カクウ純米大吟醸'),
    })

    await attachPhoto(user)
    await user.click(ocrButton())
    await screen.findByText(/スペックとして読んだ語 純米大吟醸/)

    // 読んだだけでは1文字も入らない
    expect(screen.getByLabelText('スペック')).toHaveValue('')

    // 既に打ってある内容を消さない
    await user.type(screen.getByLabelText('スペック'), '無濾過')
    await user.click(screen.getByRole('button', { name: 'スペック欄に入れる' }))

    expect(screen.getByLabelText('スペック')).toHaveValue('無濾過 純米大吟醸')

    // 2度押しても重ならない
    await user.click(screen.getByRole('button', { name: 'スペック欄に入れる' }))
    expect(screen.getByLabelText('スペック')).toHaveValue('無濾過 純米大吟醸')

    await user.click(save())
    expect(firstArg(onSubmit).spec).toBe('無濾過 純米大吟醸')
  })

  it('写真を選び直すと前の写真の候補は消える', async () => {
    const user = userEvent.setup()
    renderForm({
      resizePhoto: vi
        .fn<PhotoResizer>()
        .mockResolvedValueOnce(thumbnail())
        .mockResolvedValueOnce(thumbnail({ bytes: 20_480, width: 300, height: 400 })),
      recognizePhoto: ocrReads(MISREAD),
    })

    await attachPhoto(user)
    await user.click(ocrButton())
    expect(await screen.findAllByRole('button', { name: 'カクウ を銘柄にする' })).toHaveLength(2)

    await user.upload(
      screen.getByLabelText('写真'),
      new File(['bytes'], 'another.jpg', { type: 'image/jpeg' }),
    )
    await screen.findByText('サムネイル 20KB / 300×400')

    // 別の写真に対して前の写真の候補を出さない
    expect(screen.queryAllByRole('button', { name: /を銘柄にする$/ })).toHaveLength(0)
    expect(ocrButton()).toBeInTheDocument()
  })

  it('保存済みの写真しか無い記録では、使えない理由を書く', () => {
    renderForm({ record: makeRecord({ thumbnail: jpeg(20480) }) })

    // 長辺400pxのサムネイルに OCR をかけても読めない(仕様は変えない)
    expect(screen.getByText(/保存済みの写真は縮小済みなので文字を読み取れない/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '写真から銘柄を探す' })).toBeNull()
  })

  it('OCR を使わない経路は何も変わらない（回帰）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const recognizePhoto = ocrReads(MISREAD)
    renderForm({
      onSubmit,
      resizePhoto: vi.fn<PhotoResizer>().mockResolvedValue(thumbnail()),
      recognizePhoto,
    })

    // 写真を付けても、手で打って候補から選ぶ経路はそのまま
    await attachPhoto(user)
    await pickBrand(user, 'カクウ')
    await user.click(save())

    expect(recognizePhoto).not.toHaveBeenCalled()
    const submitted = firstArg(onSubmit)
    expect(submitted.sakenowaBrandId).toBe(BRAND_A.id)
    expect(submitted.linkStatus).toBe('manual')
    expect(submitted.prefecture).toBe('甲県')
  })
})

describe('保存と取消', () => {
  it('保存が拒否されたら理由を出す（保存できたのか黙らせない）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn().mockRejectedValue(new Error('容量が足りない'))
    renderForm({ onSubmit })

    await user.click(save())

    expect(await screen.findByText(/保存できなかった/)).toHaveTextContent('容量が足りない')
  })

  it('入力があるまま閉じると自作の確認ダイアログを出す（OS の confirm は使わない）', async () => {
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm')
    const onCancel = vi.fn()
    renderForm({ onCancel })

    await user.type(screen.getByLabelText('メモ'), '打ちかけ')
    await user.click(screen.getByRole('button', { name: '取消' }))

    expect(onCancel).not.toHaveBeenCalled()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(screen.getByText(/この画面で入れた内容は保存されない/)).toBeInTheDocument()

    // 入力に戻れる(誤って破棄させない)
    await user.click(screen.getByRole('button', { name: '入力に戻る' }))
    expect(onCancel).not.toHaveBeenCalled()
    expect(screen.getByLabelText('メモ')).toHaveValue('打ちかけ')

    await user.click(screen.getByRole('button', { name: '取消' }))
    await user.click(screen.getByRole('button', { name: '破棄して閉じる' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('何も入れていなければ確認せずに閉じる', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    renderForm({ onCancel })

    await user.click(screen.getByRole('button', { name: '取消' }))

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/この画面で入れた内容は保存されない/)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// key の既知事故(brain: 同型コンポーネントを三項で入れ替えると Fiber が再利用される)
// ---------------------------------------------------------------------------

/** 呼び側。`withKey` で `key={record.id}` を付けるかどうかだけを変える */
function EditHarness({ withKey, records }: { withKey: boolean; records: readonly SakeRecord[] }) {
  const [index, setIndex] = useState(0)
  const record = records[index]
  return (
    <>
      <button type="button" onClick={() => setIndex(1)}>
        次の記録へ
      </button>
      <RecordForm
        key={withKey ? record.id : undefined}
        record={record}
        tables={TABLES}
        today={TODAY}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />
    </>
  )
}

describe('編集フォームの同一性', () => {
  const RECORDS = [
    makeRecord({ id: 'record-1', place: '甲店' }),
    makeRecord({ id: 'record-2', place: '乙店' }),
  ]

  it('key を渡せば別の記録に切り替えたとき前の入力が残らない', async () => {
    const user = userEvent.setup()
    render(<EditHarness withKey records={RECORDS} />)

    await user.type(screen.getByLabelText('場所・店名'), 'に追記')
    expect(screen.getByLabelText('場所・店名')).toHaveValue('甲店に追記')

    await user.click(screen.getByRole('button', { name: '次の記録へ' }))

    expect(screen.getByLabelText('場所・店名')).toHaveValue('乙店')
  })

  it('key を渡さないと前の入力が持ち越される（既知事故。dev で警告する）', async () => {
    const user = userEvent.setup()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(<EditHarness withKey={false} records={RECORDS} />)

    await user.type(screen.getByLabelText('場所・店名'), 'に追記')
    await user.click(screen.getByRole('button', { name: '次の記録へ' }))

    // **これが事故**: 別の記録を開いたのに前の記録の入力が残り、そのまま上書き保存される
    expect(screen.getByLabelText('場所・店名')).toHaveValue('甲店に追記')
    // 黙って壊れないこと(dev では言う)。これが唯一の気付き口
    expect(error).toHaveBeenCalled()
    expect(error.mock.calls.map((call) => String(call[0])).join('\n')).toMatch(/RecordForm/)
  })

  it('新規と編集で見出しが違う', () => {
    renderForm()
    expect(screen.getByRole('heading', { name: '記録を追加' })).toBeInTheDocument()

    renderForm({ record: makeRecord() })
    expect(screen.getByRole('heading', { name: '記録を編集' })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// 最近飲んだ銘柄（入力を短くするための1タップ）
// ---------------------------------------------------------------------------

describe('最近飲んだ銘柄', () => {
  const RECENT = [{ brandId: BRAND_A.id, brandName: 'カクウ', lastDrankOn: '2020-01-05' }]

  it('押すと打たずに紐付き、県・蔵元・6軸が入る（サジェストと同じ受け口）', async () => {
    const user = userEvent.setup()
    renderForm({ recentBrands: RECENT })

    await user.click(screen.getByRole('button', { name: 'カクウ' }))

    expect(screen.getByText('甲県')).toBeInTheDocument()
    expect(screen.getByText('架空酒造')).toBeInTheDocument()
    for (const value of CHART_VALUES) {
      expect(screen.getByText(value)).toBeInTheDocument()
    }
  })

  // ★ 編集中に出すと、直そうとして開いた紐付けを1タップで別の銘柄にしてしまう
  it('編集のときは出さない', () => {
    renderForm({ record: makeRecord({ sakenowaBrandId: null, linkStatus: 'unlinked' }), recentBrands: RECENT })

    expect(screen.queryByText('最近飲んだ銘柄')).toBeNull()
  })

  // 選んだあとも並んでいると、押し間違いで紐付けが差し替わる
  it('銘柄を選んだら引っ込む', async () => {
    const user = userEvent.setup()
    renderForm({ recentBrands: RECENT })

    expect(screen.getByText('最近飲んだ銘柄')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'カクウ' }))

    expect(screen.queryByText('最近飲んだ銘柄')).toBeNull()
  })

  // 上流から消えた銘柄を押せる形で出すと、押しても県も蔵元も入らない紐付けができる
  it('銘柄マスタに無いものは出さない', () => {
    renderForm({ recentBrands: [{ brandId: 999999, brandName: '消えた銘柄', lastDrankOn: '2020-01-05' }] })

    expect(screen.queryByText('最近飲んだ銘柄')).toBeNull()
    expect(screen.queryByRole('button', { name: '消えた銘柄' })).toBeNull()
  })

  it('無ければ何も出さない（0件のときに見出しだけ残さない）', () => {
    renderForm({})

    expect(screen.queryByText('最近飲んだ銘柄')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 一覧から選ぶ(県 → 蔵元 → 銘柄)
// ---------------------------------------------------------------------------
//
// **打たずに選ぶ道。** 読みのデータを同梱していないので `きど` では `紀土` に届かず、
// OCR も銘柄の字を1文字も読めないことがある。ラベルから確実に読めるのは蔵元名と都道府県。
//
// 絞り込みの中身(並び・件数・行き止まりの排除)は `domain/browseBrands.test.ts` の担当で、
// ここで見るのは**画面の約束**: 既定で畳んである / 一段ずつ出す / 選んだら同じ紐付けになる。

describe('一覧から選ぶ', () => {
  const openBrowser = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: '一覧から選ぶ' }))
  }

  it('既定では畳んであり、県も蔵元も出さない', () => {
    renderForm()

    expect(screen.getByRole('button', { name: '一覧から選ぶ' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(screen.queryByRole('button', { name: /甲県 の蔵元を出す/ })).toBeNull()
  })

  it('県 → 蔵元 → 銘柄と一段ずつ出す', async () => {
    const user = userEvent.setup()
    renderForm()
    await openBrowser(user)

    // 一段目: 県と「その県の蔵元の数」
    const area = screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' })
    // 蔵元も銘柄もまだ出さない
    expect(screen.queryByRole('button', { name: /の銘柄を出す/ })).toBeNull()

    await user.click(area)

    // 二段目: その県の蔵元だけ。別の県の蔵元は出ない
    expect(screen.getByRole('button', { name: '架空酒造 の銘柄を出す（2件）' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /二号酒造/ })).toBeNull()
    // **前の段は消す。** 出しっぱなしだと縦に伸びるだけで、絞り込んでいる実感が消える
    expect(screen.queryByRole('button', { name: /の蔵元を出す/ })).toBeNull()

    await user.click(screen.getByRole('button', { name: '架空酒造 の銘柄を出す（2件）' }))

    // 三段目: その蔵の銘柄。前の2段は消えている
    expect(screen.queryByRole('button', { name: /の蔵元を出す/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /の銘柄を出す/ })).toBeNull()
    // 行は BrandSuggest と同じ情報を出す
    const row = screen.getByRole('button', { name: 'ホシ を銘柄にする' })
    expect(row).toHaveTextContent('甲県')
    expect(row).toHaveTextContent('架空酒造')
    // 紐付け済み ≠ フレーバー取得済み。選ぶ前に言う
    expect(row).toHaveTextContent('フレーバーなし')
  })

  it('選ぶと手で打って選んだときと同じ紐付けになり、一覧は畳む', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })
    await openBrowser(user)

    await user.click(screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' }))
    await user.click(screen.getByRole('button', { name: '架空酒造 の銘柄を出す（2件）' }))
    await user.click(screen.getByRole('button', { name: 'カクウ を銘柄にする' }))

    // 畳む(選んだあとも並んでいると押し間違いで紐付けが差し替わる)
    expect(screen.getByRole('button', { name: '一覧から選ぶ' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'カクウ を銘柄にする' })).toBeNull()
    // 県・蔵元・6軸まで入る = BrandSuggest から選んだときと同じ経路
    expect(screen.getByText('甲県')).toBeInTheDocument()
    expect(screen.getByText('架空酒造')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      sakenowaBrandId: BRAND_A.id,
      brandName: 'カクウ',
      prefecture: '甲県',
    })
  })

  it('いま居る段を出し、押すと一段戻る', async () => {
    const user = userEvent.setup()
    renderForm()
    await openBrowser(user)

    await user.click(screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' }))
    await user.click(screen.getByRole('button', { name: '架空酒造 の銘柄を出す（2件）' }))
    expect(screen.getByRole('button', { name: 'カクウ を銘柄にする' })).toBeInTheDocument()

    // 蔵元の段へ戻る
    await user.click(screen.getByRole('button', { name: '甲県' }))
    expect(screen.getByRole('button', { name: '架空酒造 の銘柄を出す（2件）' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'カクウ を銘柄にする' })).toBeNull()

    // 県の段へ戻る
    await user.click(screen.getByRole('button', { name: '都道府県' }))
    expect(screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /の銘柄を出す/ })).toBeNull()
  })

  // 最近飲んだ銘柄のチップと違い1タップでは確定しないので、編集中でも誤爆しない
  // OCR が外れたときの逃げ道。一覧は写真欄より上にあるので、押さないと気付けない
  it('OCR の失敗欄から一覧を開ける', async () => {
    const user = userEvent.setup()
    // 銘柄マスタに無い字だけ = 候補も鍵も出ない
    const recognizePhoto = vi
      .fn()
      .mockResolvedValue([{ text: '力', confidence: 38, source: 'horizontal' as const }])
    // OCR の欄は**原寸の元ファイル**が渡ってから出る(サムネイルには走らせない)
    renderForm({ recognizePhoto, resizePhoto: vi.fn<PhotoResizer>().mockResolvedValue(thumbnail()) })

    await user.upload(
      screen.getByLabelText('写真'),
      new File(['bytes'], 'p.jpg', { type: 'image/jpeg' }),
    )
    await user.click(await screen.findByRole('button', { name: '写真から銘柄を探す' }))
    await screen.findByText(/銘柄を読み取れなかった/)

    expect(screen.queryByRole('button', { name: /甲県 の蔵元を出す/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: '一覧から銘柄を選ぶ' }))

    // 一覧が開いて、そのまま選べる
    expect(screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' })).toBeInTheDocument()
  })

  it('編集中でも使える(最短3タップなので誤って紐付けを差し替えない)', async () => {
    const user = userEvent.setup()
    renderForm({ record: makeRecord({ sakenowaBrandId: BRAND_A.id, brandLabel: 'カクウ' }) })

    expect(screen.queryByText('最近飲んだ銘柄')).toBeNull()
    await openBrowser(user)
    expect(screen.getByRole('button', { name: '甲県 の蔵元を出す（1蔵）' })).toBeInTheDocument()
  })
})

// **書きかけが消えても戻せる**(B88)。守っていた `dirty` の確認はアプリ内の閉じる操作に
// しか効かず、iOS の PWA 破棄・SW 更新のリロード・タブ閉じでは打った内容が黙って消えていた。
describe('書きかけの退避と復元(B88)', () => {
  function draft(over: Partial<FormDraft> = {}): FormDraft {
    return {
      editingId: null,
      drankOn: '2020-02-02',
      brandLabel: 'かきかけ',
      link: null,
      linkCleared: false,
      spec: 'かきかけスペック',
      rating: 3,
      place: 'かきかけの店',
      note: 'かきかけメモ',
      thumbnail: null,
      savedAt: '2020-02-02T09:30:00.000Z',
      ...over,
    }
  }

  function spyStore(): DraftStore & { saved: FormDraft[]; cleared: number } {
    const saved: FormDraft[] = []
    let cleared = 0
    return {
      saved,
      get cleared() {
        return cleared
      },
      save: (value) => {
        saved.push(value)
      },
      clear: () => {
        cleared += 1
      },
    }
  }

  /** 退避の待ち(700ms)を実時間で越える。fake timer は userEvent と噛み合わず固まる */
  const afterDebounce = () => new Promise((resolve) => setTimeout(resolve, 900))

  it('打った内容が、少し待つと退避される', async () => {
    const user = userEvent.setup()
    const store = spyStore()
    renderForm({ draftStore: store })

    await user.type(screen.getByLabelText('メモ'), 'のこす')
    // **打つたびには書かない**(1文字ごとに IndexedDB を叩くと変換中に詰まる)
    expect(store.saved).toHaveLength(0)

    await waitFor(() => {
      expect(store.saved.at(-1)?.note).toBe('のこす')
    })
    expect(store.saved.at(-1)?.editingId).toBeNull()
  })

  // 開いただけのフォームで下書きを作ると、次に開いた人に「書きかけが残っている」と嘘を言う
  it('何も打っていなければ退避しない', async () => {
    const store = spyStore()
    renderForm({ draftStore: store })

    await afterDebounce()

    expect(store.saved).toHaveLength(0)
  })

  // ★ 勧めるだけ。開いた瞬間に流し込むと、新規作成を始めたつもりの人に前回の内容が混ざる
  it('退避があっても、押すまで本文には入らない', () => {
    renderForm({ savedDraft: draft() })

    expect(screen.getByText(/保存しないまま閉じた書きかけが残っている/)).toBeInTheDocument()
    expect(screen.getByLabelText('メモ')).toHaveValue('')
    expect(brandField()).toHaveValue('')
  })

  it('「書きかけを戻す」で本文に入り、勧めは消える', async () => {
    const user = userEvent.setup()
    const store = spyStore()
    renderForm({ savedDraft: draft(), draftStore: store })

    const before = store.cleared
    await user.click(screen.getByRole('button', { name: '書きかけを戻す' }))

    expect(screen.getByLabelText('メモ')).toHaveValue('かきかけメモ')
    expect(screen.getByLabelText('スペック')).toHaveValue('かきかけスペック')
    expect(brandField()).toHaveValue('かきかけ')
    expect(screen.queryByText(/書きかけが残っている/)).toBeNull()
    // 戻したものは役目を終えた。残すと次に開いたときも同じものを勧める
    expect(store.cleared).toBeGreaterThan(before)
  })

  it('「破棄する」で勧めが消え、退避も捨てる', async () => {
    const user = userEvent.setup()
    const store = spyStore()
    renderForm({ savedDraft: draft(), draftStore: store })

    const before = store.cleared
    await user.click(screen.getByRole('button', { name: '破棄する' }))

    expect(screen.queryByText(/書きかけが残っている/)).toBeNull()
    expect(screen.getByLabelText('メモ')).toHaveValue('')
    expect(store.cleared).toBeGreaterThan(before)
  })

  // 保存が通れば退避は要らない。残すと、既に保存済みの内容を次回「書きかけ」として勧める
  it('保存できたら退避を捨てる', async () => {
    const user = userEvent.setup()
    const store = spyStore()
    renderForm({ draftStore: store, onSubmit: () => undefined })

    await user.type(screen.getByLabelText('メモ'), 'ほぞん')
    const before = store.cleared
    await user.click(save())

    expect(store.cleared).toBeGreaterThan(before)
  })

  // 本人が「破棄する」と言った内容を退避に残さない
  it('入力を破棄して閉じたら退避も捨てる', async () => {
    const user = userEvent.setup()
    const store = spyStore()
    const onCancel = vi.fn()
    renderForm({ draftStore: store, onCancel })

    await user.type(screen.getByLabelText('メモ'), 'すてる')
    const before = store.cleared
    await user.click(screen.getByRole('button', { name: '取消' }))
    await user.click(screen.getByRole('button', { name: '破棄して閉じる' }))

    expect(onCancel).toHaveBeenCalled()
    expect(store.cleared).toBeGreaterThan(before)
  })

  // ★ 実装中に自分で埋め込んだ穴。退避は1件しか持たないので、**別の記録のフォームを
  // 開いただけ**で消えると二度と戻らない(消えたことにも気付けない)
  it('別の記録のフォームを開いただけでは、退避を捨てない', async () => {
    const store = spyStore()
    // 記録Aの下書きが在る状態で、記録Bのフォームを開く = 対象が違うので勧めない
    renderForm({ record: makeRecord({}), savedDraft: null, draftStore: store })

    await afterDebounce()

    expect(store.cleared).toBe(0)
  })

  // 打った文字を自分で消したら、退避も要らない(「書きかけが残っている」と言い続けない)
  it('打った内容を消したら退避を捨てる', async () => {
    const user = userEvent.setup()
    const store = spyStore()
    renderForm({ draftStore: store })

    await user.type(screen.getByLabelText('メモ'), 'あ')
    await waitFor(() => {
      expect(store.saved).not.toHaveLength(0)
    })
    await user.clear(screen.getByLabelText('メモ'))

    expect(store.cleared).toBeGreaterThan(0)
  })
})

// **変換確定の Enter で打ちかけの記録が保存されない**(B98)。`BrandSuggest` は自分の欄で
// これを押さえていた(コメントにも名指しで書いてある)のに、同じ form のスペック・場所・
// 日付3欄にはキーハンドラが無く、単一行 input の Enter は暗黙送信でそのまま届いていた。
// 必須は日付だけで既定が今日なので**送信は成立する** = 評価もメモも写真も入っていない
// 記録が保存されてフォームが閉じる。
describe('変換確定の Enter で送信しない(B98)', () => {
  /**
   * **`onSubmit` が呼ばれないことでは検査にならない。** jsdom は単一行 input の Enter による
   * 暗黙送信を実装していないので、ガードを外しても `onSubmit` は呼ばれず**恒真**になる
   * (実際にこれで変異検証をすり抜けた)。止めていることを直接見るために
   * `preventDefault` の有無を見る — `fireEvent` は打ち消されたら `false` を返す。
   */
  function enterWasBlocked(label: string, init: Record<string, unknown>): boolean {
    return !fireEvent.keyDown(screen.getByLabelText(label), {
      key: 'Enter',
      cancelable: true,
      ...init,
    })
  }

  it.each([['スペック'], ['場所・店名']])('%s 欄の変換中 Enter を打ち消す', (label) => {
    renderForm({})
    expect(enterWasBlocked(label, { isComposing: true })).toBe(true)
  })

  // `key` が 'Process' ではなく 'Enter' で届くブラウザがある
  it('keyCode 229 の Enter も打ち消す', () => {
    renderForm({})
    expect(enterWasBlocked('スペック', { keyCode: 229 })).toBe(true)
  })

  // 変換していない Enter は打ち消さない(下の「送信は止めない」と対で、両方向を固定する)
  it('変換していない Enter は打ち消さない', () => {
    renderForm({})
    expect(enterWasBlocked('スペック', {})).toBe(false)
  })

  // **素の Enter は殺さない。** 打ち終えた人が最短で保存できる道でもある
  it('変換していない Enter による送信は止めない', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    // **「保存」がフォームの送信ボタンとして結び付いていること**が、ブラウザが Enter で送信する
    // 条件(HTML の implicit submission は form 属性で結んだボタンも数える)。user-event は
    // フォームの子孫しか探さないので `{Enter}` では再現できない(B132 で保存を下端の枠に出した)
    const field = screen.getByLabelText<HTMLInputElement>('スペック')
    expect((save() as HTMLButtonElement).type).toBe('submit')
    expect((save() as HTMLButtonElement).form).toBe(field.form)
    expect(field.form).not.toBeNull()

    await user.type(field, '純米大吟醸')
    field.form!.requestSubmit()

    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})

// **どちらの画面で解除したかで結果が変わらない**(B99)。手動紐付け画面の解除は
// `UNLINKED_LINK` で「都道府県は消さない」と明文で決めてあるのに、編集フォームの
// 「紐付けを外す」は無条件に県を null にしていた。県は産地タブの塗りと集計の鍵なので、
// 気付くのは本数が減ってから。
describe('紐付けを外したときの都道府県(B99)', () => {
  it('表記に触れずに外しただけなら、記録が持っていた県を残す', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({
      record: makeRecord({ sakenowaBrandId: 1, brandName: '甲酒', prefecture: '甲県' }),
      onSubmit,
    })

    await user.click(screen.getByRole('button', { name: '紐付けを外す' }))
    await user.click(save())

    expect(firstArg(onSubmit).prefecture).toBe('甲県')
    expect(firstArg(onSubmit).sakenowaBrandId).toBeNull()
    expect(firstArg(onSubmit).linkStatus).toBe('unlinked')
  })

  // **表記を変えた場合は今までどおり消す。** 「別の銘柄名に前の県を残さない」が根拠なので、
  // そちらは残すと嘘になる
  it('表記を変えて外した場合は県も消す', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderForm({
      record: makeRecord({ sakenowaBrandId: 1, brandName: '甲酒', prefecture: '甲県' }),
      onSubmit,
    })

    await user.clear(brandField())
    await user.type(brandField(), 'まったく別の酒')
    await user.click(save())

    expect(firstArg(onSubmit).prefecture).toBeNull()
  })
})

// **保存を押したのに何も起きないように見える**(B104)。日付欄はフォーム最上部、保存ボタンは
// 最下部。エラーは日付欄の隣に素の `<p>` で出るだけで、スクロールも読み上げもされなかった。
describe('日付が未成立のまま保存を押したとき(B104)', () => {
  /** 3欄を空にして日付を未成立にする */
  async function clearDate(user: ReturnType<typeof userEvent.setup>) {
    for (const label of ['年', '月', '日']) {
      await user.clear(screen.getByLabelText(label))
    }
  }

  it('エラーが live region として出る(読み上げに届く)', async () => {
    const user = userEvent.setup()
    renderForm({})

    await clearDate(user)
    await user.click(save())

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('日付が成立していないので保存できない')
  })

  // 理由は画面の遥か上にある。送らないと「押しても何も起きない」ように見える
  it('理由の在る日付欄まで画面を送る', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    renderForm({})

    await clearDate(user)
    await user.click(save())

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })
})

// **標的を 44px 目安まで広げる**(B105)。本人が入れるのは「評価とメモだけ」で、評価は
// まさに飲みながら片手で押す標的。隣は別の評価値なので誤タップの代償が値の取り違えになる。
describe('評価のタップ標的(B105)', () => {
  it('評価のボタンが 44px 相当の幅を持つ', () => {
    renderForm({})

    // Tailwind の `w-11` = 2.75rem = 44px。**リテラルで書く**(文字列連結で作らない)
    expect(screen.getByRole('button', { name: '評価 3' })).toHaveClass('w-11')
  })
})

// **記録フォームの終わり方(B132)。** 保存が約1,040px下にあって最初の画面(844px)に入らず、
// 見た目も「ファイルを選択」と同じ灰色だった。
describe('保存がいつも見える(B132)', () => {
  it('保存はスクロールする本文の外に置き、主ボタンの見た目にする', () => {
    renderForm()

    // 本文の中に戻すと、下まで送らないと押せない形に戻る
    expect(save().closest('form')).toBeNull()
    expect(save().closest('.overflow-y-auto')).toBeNull()
    expect(save()).toHaveClass('bg-ink', 'min-h-11')
  })

  it('保存できなかった理由は、押したボタンと同じ枠に出す', async () => {
    const user = userEvent.setup()
    renderForm({ onSubmit: vi.fn().mockRejectedValue(new Error('容量が足りない')) })

    await user.click(save())

    const alert = await screen.findByRole('alert')
    expect(alert.closest('.overflow-y-auto')).toBeNull()
  })
})

// iOS は 16px 未満の入力欄に触れると画面を自動で拡大する。Chromium では再現しないので、
// **文字の大きさの指定そのもの**を見る
describe('入力欄の文字を 16px にする(B132)', () => {
  it('指で触る端末では、文字を打つ欄がすべて 16px', () => {
    renderForm()

    const fields = [
      ...document.querySelectorAll<HTMLElement>('input:not([type="file"]), textarea'),
    ]
    // 日付3 + 銘柄 + スペック + 場所 + メモ
    expect(fields).toHaveLength(7)
    for (const field of fields) {
      expect(field).toHaveClass('text-base')
      expect(field).not.toHaveClass('text-sm')
    }
  })
})

// 何も入れていないのに「判読できていない」、候補が並んでいるのに「該当が無い」と言っていた
describe('銘柄を選ぶ前の案内(B132)', () => {
  it('新規で空のうちは、選ばなくても保存できるとだけ言う', () => {
    renderForm()

    expect(screen.getByText('銘柄は選ばなくても保存できる。')).toBeInTheDocument()
    expect(screen.queryByText(/判読できていない/)).toBeNull()
  })

  it('候補が出ている最中に「該当が無い」と言わない', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.type(brandField(), 'カクウ')

    expect(screen.getAllByRole('option').length).toBeGreaterThan(0)
    expect(screen.queryByText(/該当が無い/)).toBeNull()
    expect(screen.getByText(/このまま保存すると未紐付けになる/)).toBeInTheDocument()
  })

  it('新規でも、選んだ後に表記を変えたら紐付けが外れたと言う', async () => {
    const user = userEvent.setup()
    renderForm()

    await pickBrand(user, 'カクウ')
    await user.type(brandField(), 'あ')

    expect(screen.getByText(/表記を変えたので紐付けを外した/)).toBeInTheDocument()
  })

  it('編集中は、いまの紐付けの状態を今までどおり出す', () => {
    renderForm({
      record: makeRecord({ sakenowaBrandId: null, brandName: null, linkStatus: 'unlinked' }),
    })

    expect(screen.getByText('未紐付け')).toBeInTheDocument()
  })
})
