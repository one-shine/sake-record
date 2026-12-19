import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { decodeBreweryArticles, type BreweryArticles } from '../../domain/breweryNote.ts'
import { RecordDetail, type NoteSource, type RecordDetailTables } from './RecordDetail.tsx'
import type { FlavorChart, SakeRecord, SakenowaBrand, SakenowaBrewery } from '../../domain/types.ts'
import { decodeFlavorTags } from '../../data/tables.ts'
import type { FlavorTagSource } from '../Timeline/flavorTagFacet.ts'

// **合成データだけを使う。** 実際の飲酒記録(日付と銘柄の対・店名・備考)はテストに転記しない
// (`data/seed/` は gitignore 済み。fixture に写すと public リポジトリに台帳が漏れる)。
// 日付は架空の1種、銘柄・蔵元・県名も架空の文字列にしてある。

const BRAND_ID = 900001
const BREWERY_ID = 800001

const BRAND: SakenowaBrand = { id: BRAND_ID, name: 'カクウ', breweryId: BREWERY_ID }
const BREWERY: SakenowaBrewery = { id: BREWERY_ID, name: '架空酒造', areaId: 7 }

/** 6軸の値は互いに異なり、他の項目(評価・日付)と重ならない2桁にしてある */
const CHART: FlavorChart = { brandId: BRAND_ID, f1: 72, f2: 64, f3: 31, f4: 58, f5: 43, f6: 66 }
const CHART_VALUES = ['72', '64', '31', '58', '43', '66']
const AXIS_LABELS = ['華やか', '芳醇', '重厚', '穏やか', 'ドライ', '軽快']

function makeRecord(over: Partial<SakeRecord> = {}): SakeRecord {
  return {
    id: 'record-1',
    drankOn: '2020-01-01',
    brandLabel: 'かくう',
    sakenowaBrandId: BRAND_ID,
    brandName: 'カクウ',
    linkStatus: 'auto',
    prefecture: '架空県',
    spec: '純米大吟醸',
    rating: null,
    place: '架空の店',
    note: '合成のメモ',
    thumbnail: null,
    sourceNo: null,
    createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-01T00:00:00.000Z',
    ...over,
  }
}

/** チャートを渡さなければ「銘柄はあるがチャートが無い」テーブルになる(ビキニ娘 id2020 のケース) */
function makeTables(chart?: FlavorChart, articles?: BreweryArticles): RecordDetailTables {
  return {
    brandById: new Map([[BRAND.id, BRAND]]),
    breweryById: new Map([[BREWERY.id, BREWERY]]),
    flavorChartByBrandId: chart === undefined ? new Map() : new Map([[chart.brandId, chart]]),
    breweryArticles: articles ?? new Map(),
  }
}

/** 蔵元の説明(B78)。**確定した表から来た体裁**で作る(記事名 → URL は実装に導かせる) */
function makeArticles(extract: string, title = '架空酒造'): BreweryArticles {
  return decodeBreweryArticles({ copyright: 'CC BY-SA 4.0', rows: [[BREWERY.id, title, extract]] })
}

function renderDetail(
  record: SakeRecord,
  tables: RecordDetailTables,
  handlers: {
    onEdit?: () => void
    onDelete?: () => void
    onClose?: () => void
    flavorTags?: FlavorTagSource
    notes?: NoteSource
    onPhotoUnreadable?: (recordId: string) => void
    onOpenLinkHelp?: () => void
    onNext?: () => void
    onPrev?: () => void
    onLink?: () => void
    sameBrand?: { records: readonly SakeRecord[]; onOpen: (recordId: string) => void }
  } = {},
) {
  return render(
    <RecordDetail
      record={record}
      tables={tables}
      flavorTags={handlers.flavorTags}
      notes={handlers.notes}
      onClose={handlers.onClose ?? (() => undefined)}
      onEdit={handlers.onEdit ?? (() => undefined)}
      onPhotoUnreadable={handlers.onPhotoUnreadable}
      onOpenLinkHelp={handlers.onOpenLinkHelp}
      onNext={handlers.onNext}
      onPrev={handlers.onPrev}
      onLink={handlers.onLink}
      onDelete={handlers.onDelete ?? (() => undefined)}
      sameBrand={handlers.sameBrand}
    />,
  )
}

/** メモの入手経路と書き込み口。既定は「1件も無い」状態 */
function noteSource(over: Partial<NoteSource> = {}, saved: Record<string, string> = {}): NoteSource {
  return {
    textOf: (target, targetId) => saved[`${target}:${String(targetId)}`],
    onSave: vi.fn(() => Promise.resolve()),
    onDelete: vi.fn(() => Promise.resolve()),
    ...over,
  }
}

/** 味タグの入手経路。既定は「読めている」状態 */
function tagSource(over: Partial<FlavorTagSource> = {}): FlavorTagSource {
  return {
    state: {
      status: 'ready',
      value: decodeFlavorTags({
        flavorTags: { copyright: 'synthetic', rows: [[1, '華やか'], [2, 'ふくよか']] },
        brandFlavorTags: { copyright: 'synthetic', rows: [[BRAND_ID, 1, 2]] },
      }),
    },
    onNeeded: vi.fn(),
    onRetry: vi.fn(),
    ...over,
  }
}

/** 「フレーバー」見出しを含む節。未取得のときここに数字が1つも無いことを見張る */
function flavorSection(): HTMLElement {
  const section = screen.getByRole('heading', { name: 'フレーバー' }).closest('section')
  if (section === null) throw new Error('フレーバー節が見つからない')
  return section
}

describe('RecordDetail', () => {
  it('紐付け済みでチャートがあるとフレーバー6軸の値を出す', () => {
    renderDetail(makeRecord(), makeTables(CHART))

    for (const label of AXIS_LABELS) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    for (const value of CHART_VALUES) {
      expect(screen.getByText(value)).toBeInTheDocument()
    }
    // 銘柄 → 蔵 の逆引きも1件だけ引く(定義域外で全件に落ちない)
    expect(screen.getByText('架空酒造')).toBeInTheDocument()
    expect(screen.queryByText('フレーバー未取得')).not.toBeInTheDocument()
  })

  it('unlinked では「フレーバー未取得」を出し、数値を1つも出さない', () => {
    // テーブルにはチャートを入れておく。**紐付いていない記録が名前や既定値でチャートを
    // 拾ってしまう実装**(全件フォールバック)ならここで数値が出て赤くなる。
    renderDetail(
      makeRecord({ sakenowaBrandId: null, brandName: null, linkStatus: 'unlinked' }),
      makeTables(CHART),
    )

    expect(screen.getByText('フレーバー未取得')).toBeInTheDocument()
    expect(screen.getByText(/さけのわの銘柄に紐付いていない/)).toBeInTheDocument()
    for (const label of AXIS_LABELS) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
    for (const value of CHART_VALUES) {
      expect(screen.queryByText(value)).not.toBeInTheDocument()
    }
    // 説明文の中の数字も許さない(「6軸」「1本」も軸の値と読めてしまう)
    expect(flavorSection().textContent ?? '').not.toMatch(/\d/)
    // 蔵元も推定しない(銘柄が決まっていないので引けない)
    expect(screen.queryByText('架空酒造')).not.toBeInTheDocument()
  })

  it('紐付け済みでもチャートが無ければ「フレーバー未取得」になり、理由は未紐付けと別文になる', () => {
    // ビキニ娘(id2020)のケース: brandId は引けるが flavorCharts に行が無い。
    // 紐付け済み(186) ≠ フレーバー取得済み(185) の区別を画面でも保つ。
    renderDetail(makeRecord({ linkStatus: 'auto' }), makeTables())

    expect(screen.getByText('フレーバー未取得')).toBeInTheDocument()
    expect(screen.getByText(/フレーバーデータが無い/)).toBeInTheDocument()
    expect(screen.queryByText(/紐付いていない/)).not.toBeInTheDocument()
    for (const value of CHART_VALUES) {
      expect(screen.queryByText(value)).not.toBeInTheDocument()
    }
    expect(flavorSection().textContent ?? '').not.toMatch(/\d/)
    // 紐付いてはいるので蔵元は出る(未取得なのはフレーバーだけ)
    expect(screen.getByText('架空酒造')).toBeInTheDocument()
  })

  it('unknown は「銘柄が判読できていない」を理由に出す(未登録とは別の状態)', () => {
    renderDetail(
      makeRecord({ sakenowaBrandId: null, brandName: null, linkStatus: 'unknown' }),
      makeTables(CHART),
    )

    expect(screen.getByText('フレーバー未取得')).toBeInTheDocument()
    expect(screen.getByText(/銘柄が判読できていない/)).toBeInTheDocument()
  })

  it('brandName が null なら brandLabel を見出しに使う', () => {
    renderDetail(
      makeRecord({
        brandName: null,
        brandLabel: '架空酒',
        sakenowaBrandId: null,
        linkStatus: 'unlinked',
      }),
      makeTables(),
    )

    expect(screen.getByRole('heading', { name: '架空酒' })).toBeInTheDocument()
    // 見出しが原本そのものなので「記録の表記」の重複行は出さない
    expect(screen.queryByText(/記録の表記/)).not.toBeInTheDocument()
  })

  it('brandName が本人の表記と違うときは原本も併記する', () => {
    renderDetail(makeRecord({ brandName: 'カクウ', brandLabel: 'かくう' }), makeTables(CHART))

    expect(screen.getByRole('heading', { name: 'カクウ' })).toBeInTheDocument()
    expect(screen.getByText('記録の表記: かくう')).toBeInTheDocument()
  })

  it('linkStatus のバッジは Timeline と同じ対応表(単一の真実源)から引く', () => {
    renderDetail(makeRecord({ linkStatus: 'alias' }), makeTables(CHART))
    expect(screen.getByText('別名')).toBeInTheDocument()

    // 未紐付けは格下げ側のラベル。Timeline の行と詳細で同じ語が出る
    renderDetail(
      makeRecord({ id: 'record-2', sakenowaBrandId: null, linkStatus: 'unlinked' }),
      makeTables(CHART),
    )
    expect(screen.getByText('未紐付け')).toBeInTheDocument()
  })

  it('未評価・未記入は空欄でなく「記録なし」「未評価」と出す', () => {
    renderDetail(makeRecord({ rating: null, spec: '', place: '', note: '' }), makeTables(CHART))

    expect(screen.getByText('未評価')).toBeInTheDocument()
    expect(screen.getAllByText('記録なし')).toHaveLength(3)
  })

  // `prefecture` は `?? ` だけで見ていたので、バックアップ JSON 由来の `''` では
  // 都道府県の欄が**空欄のまま**になる(他の欄は「記録なし」と書くのに1つだけ黙る)。
  // 未記入の判定は3通り(`null` / `''` / 空白のみ)を同じに扱う。
  it('県が空文字なら都道府県の欄を空欄にせず「記録なし」と出す', () => {
    renderDetail(
      makeRecord({ prefecture: '', rating: null, spec: '', place: '', note: '' }),
      makeTables(CHART),
    )
    // spec / place / note の3件 + 都道府県 = 4件(空文字を素通しすると3件のまま)
    expect(screen.getAllByText('記録なし')).toHaveLength(4)
  })

  it('県が空白のみでも同じ(spec / place / メモは埋まっているので1件だけ)', () => {
    renderDetail(makeRecord({ prefecture: '   ' }), makeTables(CHART))
    expect(screen.getAllByText('記録なし')).toHaveLength(1)
  })

  it('評価があれば5段階の分母つきで出す', () => {
    renderDetail(makeRecord({ rating: 4 }), makeTables(CHART))
    expect(screen.getByText('4 / 5')).toBeInTheDocument()
  })

  it('削除は確認ダイアログを経てから onDelete を呼ぶ(OS の confirm は使わない)', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    const record = makeRecord()
    renderDetail(record, makeTables(CHART), { onDelete })

    await user.click(screen.getByRole('button', { name: '削除' }))
    expect(onDelete).not.toHaveBeenCalled()
    expect(screen.getByText(/取り消せない/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '削除する' }))
    expect(onDelete).toHaveBeenCalledWith(record)
  })

  // **上流から消えた銘柄に「紐付けは済んでいる」と言い続けていた(B31)。**
  // 打てる手が違う(消えた = 紐付け直せば直る / チャートが無い = 打てる手は無い)のに同じ文だった
  describe('上流のマスタから消えた銘柄(B31)', () => {
    // マスタに載っていない銘柄ID。`makeTables` は BRAND.id しか入れない
    const vanished = () => makeRecord({ sakenowaBrandId: 999999, linkStatus: 'auto' })

    it('消えたことを名指しし、紐付け直せると言う', () => {
      renderDetail(vanished(), makeTables(CHART))

      expect(screen.getByText(/さけのわのマスタに無い/u)).toBeInTheDocument()
      // 上の注意書きとフレーバー欄の理由の両方が「紐付け直す」と言う(同じ手を2箇所で示す)
      expect(screen.getAllByText(/紐付け直す/u).length).toBeGreaterThanOrEqual(1)
    })

    it('「紐付け自体は済んでいる」と言わない', () => {
      renderDetail(vanished(), makeTables(CHART))

      expect(screen.queryByText(/紐付け自体は済んでいる/u)).toBeNull()
    })

    // **引けないことと未記入は別物。** 「記録なし」だと本人が書かなかったように読める
    it('蔵元を「記録なし」と言わない', () => {
      renderDetail(vanished(), makeTables(CHART))

      const brewery = screen.getByText('蔵元').nextElementSibling
      expect(brewery).toHaveTextContent('引けない')
      expect(brewery).not.toHaveTextContent('記録なし')
    })

    // 上流に在るがチャートだけ無い銘柄(`ビキニ娘` id2020 の実例)は今までどおり
    it('チャートが無いだけの銘柄には今までどおりの理由を出す', () => {
      renderDetail(makeRecord({ linkStatus: 'auto' }), makeTables())

      expect(screen.getByText(/紐付け自体は済んでいる/u)).toBeInTheDocument()
      expect(screen.queryByText(/さけのわのマスタに無い/u)).toBeNull()
    })

    // **味タグ節とメモ節も同じ理由を言う**(B111)。`tagIdsByBrandId` / `brandById` が
    // 空を返すのは「無い」と同じ形だが、本人は紐付け済みで打てる手は「紐付け直す」。
    // 上の警告帯が「マスタから消えている」と言っているのに、下の2節だけが別の理由を言っていた
    it('味タグ節も「無い」ではなく「引けない」と言う', () => {
      renderDetail(vanished(), makeTables(CHART), { flavorTags: tagSource() })

      const section = screen.getByRole('heading', { name: '味タグ' }).closest('section')
      expect(section).toHaveTextContent('マスタから消えているため引けない')
      expect(section).not.toHaveTextContent('さけのわにこの銘柄の味タグが無い')
    })

    it('メモ節も「銘柄が決まっていない」と言わない', () => {
      renderDetail(vanished(), makeTables(CHART), { notes: noteSource() })

      const section = screen.getByRole('heading', { name: '銘柄・蔵元のメモ' }).closest('section')
      expect(section).toHaveTextContent('マスタから消えているため、メモの置き場を引けない')
      expect(section).not.toHaveTextContent('銘柄が決まっていないのでメモの置き場が無い')
    })

    // 紐付いていない記録では今までどおり「決まっていない」と言う(言い分けが恒真でない)
    it('未紐付けの記録には今までどおり「銘柄が決まっていない」と言う', () => {
      renderDetail(makeRecord({ sakenowaBrandId: null, linkStatus: 'unlinked' }), makeTables(), {
        notes: noteSource(),
        flavorTags: tagSource(),
      })

      expect(screen.getByText(/銘柄が決まっていないのでメモの置き場が無い/)).toBeInTheDocument()
      expect(screen.getByText(/銘柄が決まっていないので味タグは引けない/)).toBeInTheDocument()
    })

    // **記録は書き換えない。** 保存した銘柄名で表示を続ける(types.ts の brandName の設計)
    it('保存した銘柄名で表示を続ける', () => {
      renderDetail(vanished(), makeTables(CHART))

      expect(screen.getByRole('heading', { name: 'カクウ' })).toBeInTheDocument()
    })
  })

  // **取り消せない操作の確認文で対象が空だった(B37)。** 銘柄不明の記録は `brandName` が null で
  // `brandLabel` が空文字なので、`??` では拾えず「2026年7月26日の「」を削除する」になっていた
  // (実ブラウザで観測)。押す前に何を消すのか確かめられない
  describe('銘柄の無い記録の削除の確認(B37)', () => {
    const unknown = () =>
      makeRecord({ sakenowaBrandId: null, brandName: null, brandLabel: '', linkStatus: 'unknown' })

    it('空の鉤括弧を出さない', async () => {
      const user = userEvent.setup()
      renderDetail(unknown(), makeTables(CHART))

      await user.click(screen.getByRole('button', { name: '削除' }))

      expect(screen.queryByText(/「」/u)).toBeNull()
      expect(screen.getByText(/銘柄不明の記録を削除する/u)).toBeInTheDocument()
    })

    // **鉤括弧に入れると、代替の語が記録に書かれた銘柄名のように読める**
    it('代替の語を鉤括弧に入れない', async () => {
      const user = userEvent.setup()
      renderDetail(unknown(), makeTables(CHART))

      await user.click(screen.getByRole('button', { name: '削除' }))

      expect(screen.queryByText(/「銘柄不明の記録」/u)).toBeNull()
    })

    it('銘柄名があるときは今までどおり鉤括弧で囲む', async () => {
      const user = userEvent.setup()
      renderDetail(makeRecord({ brandName: 'カクウ' }), makeTables(CHART))

      await user.click(screen.getByRole('button', { name: '削除' }))

      expect(screen.getByText(/「カクウ」を削除する/u)).toBeInTheDocument()
    })

    // 見出しも同じ関数から出る。空の見出しを描かない
    it('見出しも空にならない', () => {
      renderDetail(unknown(), makeTables(CHART))
      expect(screen.getByRole('heading', { name: '銘柄不明の記録' })).toBeInTheDocument()
    })
  })

  it('確認をやめると削除ダイアログが閉じる', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    renderDetail(makeRecord(), makeTables(CHART), { onDelete })

    await user.click(screen.getByRole('button', { name: '削除' }))
    await user.click(screen.getByRole('button', { name: 'やめる' }))

    expect(screen.queryByText(/取り消せない/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '削除' })).toBeInTheDocument()
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('編集と閉じるは親に渡すだけ(この画面はフォームも開閉機構も持たない)', async () => {
    const user = userEvent.setup()
    const onEdit = vi.fn()
    const onClose = vi.fn()
    const record = makeRecord()
    renderDetail(record, makeTables(CHART), { onEdit, onClose })

    await user.click(screen.getByRole('button', { name: '編集' }))
    expect(onEdit).toHaveBeenCalledWith(record)

    await user.click(screen.getByRole('button', { name: '閉じる' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('日付は和文で出し、machine 可読な datetime を保つ', () => {
    renderDetail(makeRecord({ drankOn: '2020-01-01' }), makeTables(CHART))

    expect(screen.getByText('2020年1月1日')).toHaveAttribute('datetime', '2020-01-01')
  })
})

// 保存形をバイト列にして「実体だけが失われる」経路は塞いだ(B72)が、**デコードできない写真は
// 依然あり得る**。壊れた画像の印だけでは「消えた」としか見えないので、何が起きたかを書く
describe('保存された写真を読めないとき', () => {
  it('壊れた画像の印ではなく、理由と打てる手を出す', async () => {
    const record = makeRecord({ thumbnail: new ArrayBuffer(8) })
    renderDetail(record, makeTables())

    const img = await screen.findByRole('img', { hidden: true })
    fireEvent.error(img)

    expect(screen.getByText(/この端末に保存された写真を読めなかった/)).toBeInTheDocument()
    expect(screen.getByText(/次の同期で同期先から取り直す/)).toBeInTheDocument()
  })

  // ★ **案内した取り直しを実際に起こす**(B89)。積むのは store の仕事なので親に伝える。
  // 積まないと、同期先に良い複製が在るのに二度と取りに行かず、案内だけが出続ける
  it('取り直しの待ち行列に積めるよう、親に伝える', async () => {
    const onPhotoUnreadable = vi.fn()
    const record = makeRecord({ id: 'r-broken', thumbnail: new ArrayBuffer(8) })
    renderDetail(record, makeTables(), { onPhotoUnreadable })

    fireEvent.error(await screen.findByRole('img', { hidden: true }))

    expect(onPhotoUnreadable).toHaveBeenCalledWith('r-broken')
  })

  // `onError` は再描画のたびに飛びうる。同じ写真で積み直しても害は無いが、
  // 「1回の失敗 = 1回の通知」を保っておくと呼び側が数を信じられる
  it('同じ写真では二度伝えない', async () => {
    const onPhotoUnreadable = vi.fn()
    renderDetail(makeRecord({ thumbnail: new ArrayBuffer(8) }), makeTables(), {
      onPhotoUnreadable,
    })

    const img = await screen.findByRole('img', { hidden: true })
    fireEvent.error(img)
    fireEvent.error(img)

    expect(onPhotoUnreadable).toHaveBeenCalledTimes(1)
  })
})

// 絞り込みに「味タグ」があるのに、絞られた記録を開いても何も書いていない状態だった(実機で指摘)。
// **絞る根拠は、絞られた側に見えていること**
describe('味タグ', () => {
  it('銘柄に付いた語を出し、絞り込みと同じものだと書く', async () => {
    renderDetail(makeRecord(), makeTables(), { flavorTags: tagSource() })

    expect(await screen.findByRole('heading', { name: '味タグ' })).toBeInTheDocument()
    expect(screen.getByText('華やか')).toBeInTheDocument()
    expect(screen.getByText('ふくよか')).toBeInTheDocument()
    // **軸の名前を「味」と略さない**(B116)。下端タブの「味」は6軸の分布で、味タグの絞り込みは無い
    expect(screen.getByText(/絞り込み「味タグ」はこの語で絞る/)).toBeInTheDocument()
  })

  // **並べ替えないと、どの銘柄を開いても先頭が 酸味・辛口・旨味 になる**(実データで
  // 半数以上の銘柄に付いている語なので、生の並びの先頭は銘柄を区別しない = B76)
  it('その語が付く銘柄の少ない順に並べ、件数を添える', async () => {
    // 語1は3銘柄・語2は1銘柄・語3は2銘柄に付く。この銘柄が持つのは 1,2,3 の3語
    const source = tagSource({
      state: {
        status: 'ready',
        value: decodeFlavorTags({
          flavorTags: {
            copyright: 'synthetic',
            rows: [
              [1, 'ありふれた語'],
              [2, '珍しい語'],
              [3, '中くらいの語'],
            ],
          },
          brandFlavorTags: {
            copyright: 'synthetic',
            rows: [
              [BRAND_ID, 1, 2, 3],
              [901, 1, 3],
              [902, 1],
            ],
          },
        }),
      },
    })
    renderDetail(makeRecord(), makeTables(), { flavorTags: source })

    const list = (await screen.findByRole('heading', { name: '味タグ' }))
      .closest('section')
      ?.querySelector('ul')
    if (list == null) throw new Error('味タグの一覧が無い')
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      '珍しい語1',
      '中くらいの語2',
      'ありふれた語3',
    ])
    // 添えた数の意味と分母を画面から読める(並びの理由が説明できない状態にしない)
    expect(screen.getByText(/その語が付く銘柄数/)).toBeInTheDocument()
    expect(screen.getByText(/全3銘柄中/)).toBeInTheDocument()
  })

  // 開いたときが取得の起点。起動時には取らない資源なので、ここで言わないと永久に読み込まれない
  it('開いたときに「要る」と伝える', () => {
    const onNeeded = vi.fn()
    renderDetail(makeRecord(), makeTables(), {
      flavorTags: tagSource({ state: { status: 'idle' }, onNeeded }),
    })
    expect(onNeeded).toHaveBeenCalled()
  })

  // **0件と「読めていない」を同じ見た目にしない**(推定で埋めないのと同じ規律)
  it('上流に語が無いときは、無いと言う', () => {
    renderDetail(makeRecord(), makeTables(), {
      flavorTags: tagSource({
        state: {
          status: 'ready',
          value: decodeFlavorTags({
            flavorTags: { copyright: 'synthetic', rows: [[1, '華やか']] },
            brandFlavorTags: { copyright: 'synthetic', rows: [] },
          }),
        },
      }),
    })
    expect(screen.getByText(/さけのわにこの銘柄の味タグが無い/)).toBeInTheDocument()
  })

  it('紐付いていない記録では、紐付ければ出ると言う', () => {
    renderDetail(makeRecord({ sakenowaBrandId: null, linkStatus: 'unlinked' }), makeTables(), {
      flavorTags: tagSource(),
    })
    expect(screen.getByText(/銘柄が決まっていないので味タグは引けない/)).toBeInTheDocument()
  })

  it('読み込めなかったら理由と再試行を出す', async () => {
    const onRetry = vi.fn()
    renderDetail(makeRecord(), makeTables(), {
      flavorTags: tagSource({ state: { status: 'error', message: '取れなかった' }, onRetry }),
    })
    expect(screen.getByText(/味タグを読み込めなかった/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '再試行' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('渡さなければ節ごと出さない(この画面が味タグを要求しない配線もある)', () => {
    renderDetail(makeRecord(), makeTables())
    expect(screen.queryByRole('heading', { name: '味タグ' })).not.toBeInTheDocument()
  })
})

// スペックを見ていないことを画面に書く。書かないと「純米大吟醸と本醸造で同じ値が出る」理由が
// 本人に分からない(実機で指摘された)
describe('6軸の但し書き', () => {
  it('銘柄に紐づく値で、スペックを見ていないと書く', () => {
    renderDetail(makeRecord(), makeTables(CHART))
    expect(screen.getByText(/スペック（純米大吟醸・本醸造など）は見ていない/)).toBeInTheDocument()
  })
})

// 銘柄・蔵元のメモ(B76)。**記録1件のメモとは別物**で、同じ銘柄の記録すべてに出る
describe('銘柄・蔵元のメモ', () => {
  it('銘柄と蔵元それぞれに書く欄を出す', () => {
    renderDetail(makeRecord(), makeTables(CHART), { notes: noteSource() })

    expect(screen.getByRole('heading', { name: '銘柄・蔵元のメモ' })).toBeInTheDocument()
    expect(screen.getByLabelText('カクウ（銘柄）のメモ')).toBeInTheDocument()
    expect(screen.getByLabelText('架空酒造（蔵元）のメモ')).toBeInTheDocument()
    // 記録1件のメモと混ざらないことを画面から読める
    expect(screen.getByText(/1本ごとのメモは上の「メモ」に書く/)).toBeInTheDocument()
  })

  it('保存されているメモが欄に入っている', () => {
    renderDetail(makeRecord(), makeTables(CHART), {
      notes: noteSource({}, { [`brand:${String(BRAND_ID)}`]: '保存済みの文' }),
    })
    expect(screen.getByLabelText('カクウ（銘柄）のメモ')).toHaveValue('保存済みの文')
  })

  it('書いて押すと、前後の空白を落とした本文で保存を頼む', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn(() => Promise.resolve())
    renderDetail(makeRecord(), makeTables(CHART), { notes: noteSource({ onSave }) })

    await user.type(screen.getByLabelText('カクウ（銘柄）のメモ'), '  書いた  ')
    await user.click(screen.getAllByRole('button', { name: '保存する' })[0]!)

    expect(onSave).toHaveBeenCalledWith({ target: 'brand', targetId: BRAND_ID, text: '書いた' })
  })

  // **押していない変更を黙って捨てない。** 閉じてから気付くより先に画面で言う
  it('打っただけで押していないときは、保存していないと画面に出る', async () => {
    const user = userEvent.setup()
    renderDetail(makeRecord(), makeTables(CHART), { notes: noteSource() })

    expect(screen.queryByText('保存していない変更がある')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('カクウ（銘柄）のメモ'), 'あ')
    expect(screen.getByText('保存していない変更がある')).toBeInTheDocument()
  })

  // **空にする操作は削除に落とす。** 空文字のまま生きている行を作らない(store 側と対)
  it('空にしただけでは保存を押せず、消し方を画面で言う', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn(() => Promise.resolve())
    renderDetail(makeRecord(), makeTables(CHART), {
      notes: noteSource({ onSave }, { [`brand:${String(BRAND_ID)}`]: '書いてある' }),
    })

    await user.clear(screen.getByLabelText('カクウ（銘柄）のメモ'))
    expect(screen.getByText(/空にするだけでは消えない/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '保存する' })[0]).toBeDisabled()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('「消す」は保存されているときだけ出る', () => {
    renderDetail(makeRecord(), makeTables(CHART), { notes: noteSource() })
    expect(screen.queryByRole('button', { name: '消す' })).not.toBeInTheDocument()

    renderDetail(makeRecord({ id: 'r2' }), makeTables(CHART), {
      notes: noteSource({}, { [`brand:${String(BRAND_ID)}`]: 'ある' }),
    })
    expect(screen.getAllByRole('button', { name: '消す' }).length).toBeGreaterThan(0)
  })

  // **保存に失敗したうえに書いた文まで失う、をしない**
  it('保存に失敗したら理由を出し、打った文字を消さない', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn(() => Promise.reject(new Error('容量が足りない')))
    renderDetail(makeRecord(), makeTables(CHART), { notes: noteSource({ onSave }) })

    const field = screen.getByLabelText('カクウ（銘柄）のメモ')
    await user.type(field, '消えたら困る')
    await user.click(screen.getAllByRole('button', { name: '保存する' })[0]!)

    expect(await screen.findByRole('alert')).toHaveTextContent('容量が足りない')
    expect(field).toHaveValue('消えたら困る')
  })

  // 宛先の銘柄が決まらないと書いても行き場が無い(`unlinked` に推定値を埋めないのと同じ規律)
  it('紐付いていない記録では書けず、紐付ければ書けると言う', () => {
    renderDetail(
      makeRecord({ sakenowaBrandId: null, brandName: null, linkStatus: 'unlinked' }),
      makeTables(CHART),
      { notes: noteSource() },
    )

    expect(screen.getByText(/銘柄が決まっていないのでメモの置き場が無い/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /のメモ/ })).not.toBeInTheDocument()
  })

  it('渡さなければ節ごと出さない', () => {
    renderDetail(makeRecord(), makeTables(CHART))
    expect(screen.queryByRole('heading', { name: '銘柄・蔵元のメモ' })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// 蔵元の説明(B78)
// ---------------------------------------------------------------------------
//
// **出典が本文と同じ場所に出ることが表示義務そのもの。** CC BY-SA 4.0 は記事URLと
// ライセンスURI を求めていて、蔵ごとに別の記事なのでフッタの1行では満たせない
// (産地マップの CC-BY 4項目を使用箇所に併記しているのと同じ判断)。

describe('蔵元の説明(B78)', () => {
  const EXTRACT = '架空県架空市にある酒造会社。1900年創業で、代表銘柄は架空酒。'

  it('確定した行があれば蔵元名を見出しにして書き出しを出す', () => {
    renderDetail(makeRecord(), makeTables(undefined, makeArticles(EXTRACT)))

    expect(screen.getByText(`${BREWERY.name}について`)).toBeInTheDocument()
    // **一字も変えずに出す**(変えると Adapted Material になり継承が発生する)
    expect(screen.getByText(EXTRACT)).toBeInTheDocument()
  })

  it('記事へのリンクとライセンスへのリンクを本文の隣に出す(CC BY-SA の表示義務)', () => {
    renderDetail(makeRecord(), makeTables(undefined, makeArticles(EXTRACT, '架空酒造 (企業)')))

    const article = screen.getByRole('link', { name: /架空酒造 \(企業\)/u })
    expect(article).toHaveAttribute(
      'href',
      'https://ja.wikipedia.org/wiki/%E6%9E%B6%E7%A9%BA%E9%85%92%E9%80%A0_(%E4%BC%81%E6%A5%AD)',
    )
    expect(screen.getByRole('link', { name: 'CC BY-SA 4.0' })).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by-sa/4.0/',
    )
  })

  // **段落の切れ目を潰さない。** 同梱データは記事の段落を改行1つで持っている。
  // 1つの <p> に入れると HTML の空白畳み込みで改行が消え、500字超が塊になって読めない
  // (`新政酒造` は 552字で実測)。語には触れず、切れ目で分けるだけ。
  it('改行で区切られた段落をそれぞれの段落として出す', () => {
    const 冒頭 = '架空県架空市にある酒造会社。'
    const 概要 = '1900年創業で、代表銘柄は架空酒。'
    renderDetail(makeRecord(), makeTables(undefined, makeArticles(`${冒頭}\n${概要}`)))

    // 2つの段落が別々の要素として出る(連結された1つの塊では見つからない)
    expect(screen.getByText(冒頭)).toBeInTheDocument()
    expect(screen.getByText(概要)).toBeInTheDocument()
    expect(screen.getByText(冒頭).tagName).toBe('P')
    expect(screen.getByText(冒頭)).not.toBe(screen.getByText(概要))
  })

  // **確定した行が無いのが既定の状態。** 節ごと出さない(見出しだけの空欄を作らない)
  it('その蔵元の行が無ければ節ごと出さない', () => {
    renderDetail(makeRecord(), makeTables())

    expect(screen.queryByText(`${BREWERY.name}について`)).toBeNull()
  })

  // 宛先の蔵元が決まらない記録には出しようが無い
  it('銘柄に紐付いていない記録には出さない', () => {
    renderDetail(
      makeRecord({ sakenowaBrandId: null, linkStatus: 'unlinked' }),
      makeTables(undefined, makeArticles(EXTRACT)),
    )

    expect(screen.queryByText(EXTRACT)).toBeNull()
  })

  // **別の蔵の説明を出さない**(定義域外のキーで全件に落ちてはならない、の表示側)
  it('別の蔵元の行しか無ければ何も出さない', () => {
    const others = decodeBreweryArticles({
      copyright: 'CC BY-SA 4.0',
      rows: [[BREWERY.id + 1, '別の酒造', '別の蔵の説明。']],
    })
    renderDetail(makeRecord(), makeTables(undefined, others))

    expect(screen.queryByText('別の蔵の説明。')).toBeNull()
  })
})

// **バッジの意味へ辿れるようにする**(B108)。説明は `title` 属性にしか無く、タッチ端末では
// 出ない。同じ文は「知る > アプリ」の凡例が可視で持っているのに、そこへ来る道が無かった
// (下位タブを指して開けるのはフッタの「出典とライセンス」だけだった)。
describe('バッジの意味への導線(B108)', () => {
  it('渡されたときだけボタンを出し、押すと親に渡す', async () => {
    const user = userEvent.setup()
    const onOpenLinkHelp = vi.fn()
    renderDetail(makeRecord(), makeTables(), { onOpenLinkHelp })

    await user.click(screen.getByRole('button', { name: 'バッジの意味' }))
    expect(onOpenLinkHelp).toHaveBeenCalledTimes(1)
  })

  it('渡されなければ描かない', () => {
    renderDetail(makeRecord(), makeTables())
    expect(screen.queryByRole('button', { name: 'バッジの意味' })).toBeNull()
  })
})

describe('同じ銘柄の記録(B125)', () => {
  function section(): HTMLElement {
    return screen.getByRole('heading', { name: '同じ銘柄の記録' }).closest('section') as HTMLElement
  }

  it('他の記録を並べ、この記録を含めた本数と評価の平均を分母つきで出す', async () => {
    const onOpen = vi.fn()
    const others = [
      makeRecord({ id: 'b', drankOn: '1999-03-04', rating: 3, spec: '純米 しぼりたて' }),
      makeRecord({ id: 'c', drankOn: '1999-02-01', rating: null }),
    ]
    renderDetail(makeRecord({ id: 'a', rating: 5 }), makeTables(CHART), {
      sameBrand: { records: others, onOpen },
    })
    expect(section()).toHaveTextContent('この記録を含めて3本。評価の付いた2本の平均は 4.0 / 5。')
    const buttons = within(section()).getAllByRole('button')
    expect(buttons[0]).toHaveTextContent('1999年3月4日3 / 5純米 しぼりたて')
    expect(buttons[1]).toHaveTextContent('未評価')
    await userEvent.click(buttons[1])
    expect(onOpen).toHaveBeenCalledWith('c')
  })

  it('評価が1本も無ければ平均を出さない(0 で数えない)', () => {
    renderDetail(makeRecord({ rating: null }), makeTables(CHART), {
      sameBrand: { records: [makeRecord({ id: 'x', rating: null })], onOpen: () => undefined },
    })
    expect(section()).toHaveTextContent('評価の付いた記録は無い')
  })

  it('他に0本なら節を描かない', () => {
    renderDetail(makeRecord(), makeTables(CHART), {
      sameBrand: { records: [], onOpen: () => undefined },
    })
    expect(screen.queryByRole('heading', { name: '同じ銘柄の記録' })).toBeNull()
  })
})

// **書きかけの銘柄・蔵元のメモが、閉じるだけで黙って消えていた(B130)。** 本番ビルドで観測:
// 打って「閉じる」→ 開き直すと空。記録フォームには破棄の確認と退避(B88)があるのに、
// こちらは「保存していない変更がある」の小さな文だけで、閉じる操作は素通しだった。
describe('書きかけのメモを黙って捨てない(B130)', () => {
  const brandNote = () => screen.getByLabelText('カクウ（銘柄）のメモ')
  const breweryNote = () => screen.getByLabelText('架空酒造（蔵元）のメモ')
  const confirmTitle = { name: '書きかけのメモを破棄する' }

  it.each([
    ['銘柄', brandNote],
    ['蔵元', breweryNote],
  ])('%sのメモが書きかけなら、閉じる前に確認する', async (_, field) => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderDetail(makeRecord(), makeTables(), { notes: noteSource(), onClose })

    await user.type(field(), '書きかけ')
    await user.click(screen.getByRole('button', { name: '閉じる' }))

    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', confirmTitle)).toBeInTheDocument()

    // 戻れば打った文字が残っている
    await user.click(screen.getByRole('button', { name: 'メモに戻る' }))
    expect(screen.queryByRole('dialog', confirmTitle)).toBeNull()
    expect(field()).toHaveValue('書きかけ')

    await user.click(screen.getByRole('button', { name: '閉じる' }))
    await user.click(screen.getByRole('button', { name: '破棄する' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // 片方だけを見る実装だと、もう片方を保存した瞬間に残りが素通しになる
  it('片方を元に戻しても、もう片方が書きかけなら確認する', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderDetail(makeRecord(), makeTables(), { notes: noteSource(), onClose })

    await user.type(brandNote(), 'あ')
    await user.type(breweryNote(), 'い')
    await user.clear(breweryNote())
    await user.click(screen.getByRole('button', { name: '閉じる' }))

    expect(onClose).not.toHaveBeenCalled()
  })

  // 編集と紐付けは銘柄を変えうる。変わると欄ごと作り直されて、書いた文が黙って消える
  it.each([['編集'], ['紐付けを見直す'], ['前の記録']])('「%s」も同じ確認を通す', async (name) => {
    const user = userEvent.setup()
    const go = vi.fn()
    renderDetail(makeRecord(), makeTables(), {
      notes: noteSource(),
      onEdit: go,
      onLink: go,
      onPrev: go,
    })

    await user.type(brandNote(), '書きかけ')
    await user.click(screen.getByRole('button', { name }))
    expect(go).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '破棄する' }))
    expect(go).toHaveBeenCalledTimes(1)
  })

  // 戻るボタンではエントリが既に消費されている。**閉じなかったと返さないと積み直されず**、
  // 確認が同じ深さに乗って出直し続ける(B81)
  it('端末の戻るでも確認し、履歴のエントリを積み直す', async () => {
    const user = userEvent.setup()
    vi.spyOn(window.history, 'back').mockImplementation(() => {})
    window.history.replaceState(null, '', window.location.href)
    const onClose = vi.fn()
    renderDetail(makeRecord(), makeTables(), { notes: noteSource(), onClose })
    await user.type(brandNote(), '書きかけ')
    const pushState = vi.spyOn(window.history, 'pushState')

    fireEvent(window, new PopStateEvent('popstate', { state: null }))

    expect(onClose).not.toHaveBeenCalled()
    expect(await screen.findByRole('dialog', confirmTitle)).toBeInTheDocument()
    // 詳細の積み直しと、確認ダイアログの分
    expect(pushState).toHaveBeenCalledTimes(2)
    vi.restoreAllMocks()
  })

  // 起動時の同期は詳細を開いたあとに終わりうる。本人は何も書いていない
  it.each([
    ['別の端末で書き換わった', '新しい文'],
    ['別の端末で消された', null],
  ])('同期で保存側が%sだけなら、書きかけと言わず欄を追随させる', async (_, next) => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const key = `brand:${String(BRAND_ID)}`
    const detail = (saved: Record<string, string>) => (
      <RecordDetail
        record={makeRecord()}
        tables={makeTables()}
        notes={noteSource({}, saved)}
        onClose={onClose}
        onEdit={() => undefined}
        onDelete={() => undefined}
      />
    )
    const { rerender } = render(detail({ [key]: '古い文' }))
    rerender(detail(next === null ? {} : { [key]: next }))

    expect(brandNote()).toHaveValue(next ?? '')
    await user.click(screen.getByRole('button', { name: '閉じる' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('書きかけの最中に保存側が変わっても、打った文は消さない', async () => {
    const user = userEvent.setup()
    const key = `brand:${String(BRAND_ID)}`
    const detail = (text: string) => (
      <RecordDetail
        record={makeRecord()}
        tables={makeTables()}
        notes={noteSource({}, { [key]: text })}
        onClose={() => undefined}
        onEdit={() => undefined}
        onDelete={() => undefined}
      />
    )
    const { rerender } = render(detail('古い文'))
    await user.type(brandNote(), 'に足した')
    rerender(detail('新しい文'))

    expect(brandNote()).toHaveValue('古い文に足した')
  })

  it('「次の記録」と「バッジの意味」も同じ確認を通す', async () => {
    const user = userEvent.setup()
    const onNext = vi.fn()
    const onOpenLinkHelp = vi.fn()
    renderDetail(makeRecord(), makeTables(), { notes: noteSource(), onNext, onOpenLinkHelp })

    await user.type(brandNote(), '書きかけ')
    await user.click(screen.getByRole('button', { name: 'バッジの意味' }))
    expect(onOpenLinkHelp).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'メモに戻る' }))

    await user.click(screen.getByRole('button', { name: '次の記録' }))
    expect(onNext).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '破棄する' }))

    expect(onNext).toHaveBeenCalledTimes(1)
    // 次の記録が同じ銘柄だと欄は作り直されない。**破棄すると答えた文を残さない**
    expect(brandNote()).toHaveValue('')
  })

  it('何も書いていなければ確認しない', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderDetail(makeRecord(), makeTables(), {
      notes: noteSource({}, { [`brand:${String(BRAND_ID)}`]: '保存済み' }),
      onClose,
    })

    // 空にしただけでは保存済みのメモは消えない = 失うものが無い
    await user.clear(brandNote())
    await user.click(screen.getByRole('button', { name: '閉じる' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('削除の確認で、書きかけのメモも消えると言う', async () => {
    const user = userEvent.setup()
    renderDetail(makeRecord(), makeTables(), { notes: noteSource() })

    await user.type(brandNote(), '書きかけ')
    await user.click(screen.getByRole('button', { name: '削除' }))

    expect(screen.getByText(/書きかけのメモも消える/)).toBeInTheDocument()
  })
})
