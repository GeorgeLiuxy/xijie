import { useEffect, useRef, useState } from "react"

import { LangProvider, isZh, useI18n, WORLD_IDS, type WorldId } from "../i18n"

import { destination, routes } from "../study/journeys"

import { GiftArt } from "../post/PostalArt"

import { PostalFlight } from "../post/PostalFlight"

import { fxPrefs, haptic, chime } from "../ui"

import type { Gift } from "../model"

import { wishes, type Wish, type Flight } from "./types"

import { homeFlight, relayUrl, request } from "./client"

import { FuelPort } from "./FuelPort"

import { WingMark } from "../brand/WingMark"
import { worldPreview } from "../worlds"

import "./relay.css"

export function RelayEntry() {
  return (
    <LangProvider>
      <Station />
    </LangProvider>
  )
}

function Station() {
  const { lang } = useI18n(),
    zh = isZh(lang)

  const msg = (cn: string, en: string) => (zh ? cn : en)

  const initialId = location.pathname.match(/\/relay\/([^/]+)\/?$/)?.[1] ?? ""

  const [id, setId] = useState(initialId),
    [flight, setFlight] = useState<Flight | null>(null)

  const [loaded, setLoaded] = useState(false),
    [failed, setFailed] = useState(false),
    [retry, setRetry] = useState(0)

  const [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [manualShare, setManualShare] = useState(false)

  const [screen, setScreen] =
    useState<"station" | "redeem" | "flight" | "receipt">("station")

  const [deliveryPhoto, setDeliveryPhoto] = useState("")
  const [ownReceipt, setOwnReceipt] = useState(false)
  const tear = useRef<number | null>(null)

  const requested = new URLSearchParams(location.search).get("world") as WorldId

  const [world, setWorld] = useState<WorldId>(
      WORLD_IDS.includes(requested) ? requested : "isles",
    ),
    [gift, setGift] = useState<Gift>("ball")

  const [message, setMessage] = useState("")

  const lock = useRef(false),
    createId = useRef("")

  const mounted = useRef(true)

  const calm =
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    fxPrefs.calm

  function accept(next: Flight) {
    setFlight((old) =>
      old &&
      old.id === next.id &&
      (old.count > next.count || (old.returnParcel && !next.returnParcel))
        ? old
        : next,
    )

    setFailed(false)
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let live = true,
      reading = false

    async function refresh() {
      if (reading) return
      reading = true

      try {
        if (id) {
          const f = await request<Flight>(id)
          if (live) accept(f)
        } else {
          const { flight: own, ticket } = await homeFlight()
          const creating = new URLSearchParams(location.search).has("new")
          const current = own && !(creating && own.count === own.capacity) ? own : creating ? null : ticket
          if (live) {
            if (current) {
              accept(current)
              setId(current.id)
              history.replaceState(null, "", relayUrl(current.id))
            } else {
              setFailed(false)
              setFlight(null)
            }
          }
        }
      } catch {
        if (live) setFailed(true)
      } finally {
        reading = false
        if (live) setLoaded(true)
      }
    }

    void refresh()

    const timer = window.setInterval(() => {
      if (!document.hidden && id) void refresh()
    }, 1500)

    document.addEventListener("visibilitychange", refresh)

    return () => {
      live = false
      clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [id, retry])

  async function commit(
    path: string,
    body: object,
    success?: (next: Flight) => void,
  ) {
    if (lock.current) return

    lock.current = true
    setBusy(true)
    setNotice("")

    try {
      const next = await request<Flight>(path, body)

      if (!mounted.current) return

      accept(next)
      success?.(next)
    } catch {
      if (mounted.current)
        setNotice(
          msg(
            "未能确认结果，请重试。重复操作只记一次。",
            "Could not confirm. Retry safely.",
          ),
        )
    } finally {
      lock.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const create = () => {
    if (!createId.current) {
      const bytes = crypto.getRandomValues(new Uint8Array(16))

      bytes[6] = (bytes[6] & 15) | 64
      bytes[8] = (bytes[8] & 63) | 128

      const hex = Array.from(bytes, (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("")

      createId.current = [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20),
      ].join("-")
    }

    void commit("new", { id: createId.current, world, gift, message }, (f) => {
      setId(f.id)
      history.replaceState(null, "", relayUrl(f.id))
      haptic(12)
    })
  }

  function assist(wish: Wish) {
    if (!flight || flight.seat !== null) return
    void commit(id + "/fuel", { wish }, (f) => {
      if (f.seat === null) {
        setNotice(
          msg(
            "四处信标刚刚都亮了，可以一起看了。",
            "All four beacons are lit. Come watch the journey.",
          ),
        )
        return
      }

      haptic([12, 30, 22])
      chime("connect")
    })
  }

  function redeem() {
    void commit(id + "/redeem", { world, gift }, () => {
      chime("tick")
      haptic(10)
      setScreen("station")
    })
  }

  function unseal() {
    tear.current = null
    chime("tick")
    haptic(8)
    setScreen("redeem")
  }

  async function share() {
    setNotice("")

    try {
      if (navigator.share)
        await navigator.share({
          title: msg("一起寄出一份心意", "Send a gift together"),
          text: inviteText,
          url: relayUrl(id),
        })
      else {
        await navigator.clipboard.writeText(inviteText + "\n" + relayUrl(id))
        setNotice(msg("邀请链接和寄件说明已复制。", "Invitation link copied."))
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setManualShare(true)
    }
  }

  const worldName = destination(flight?.world ?? world, lang)

  const me = flight?.seat,
    helper = me != null && me > 0,
    full = !!flight && flight.count === flight.capacity

  const cargoName = flight?.gift === "cloth" ? msg("条纹方巾","woven scarf") : msg("旧红球","red ball")
  const left = flight ? flight.capacity - flight.count : 0
  const inviteText = [
    flight?.message,
    full ? msg(`「${cargoName}」已出发，一起看它抵达${worldName.place}。`, `Follow the ${cargoName} to ${worldName.place}.`) :
      msg(`「${cargoName}」要寄到${worldName.place}，发出邀请时还差 ${left} 位同行者。捎一句祝愿，你也能寄一件回程礼物。`,
          `Help send the ${cargoName} to ${worldName.place}. ${left} more ${left === 1 ? 'person was' : 'people were'} needed when this invitation was shared. Enclose a wish and get postage for your own parcel.`),
  ].filter(Boolean).join("\n")

  const controls = (label: string) => (
    <fieldset className="rw-choices">
      <legend>{label}</legend>
      <select
        value={world}
        aria-label={msg("收件坐标", "Destination")}
        onChange={(e) => setWorld(e.target.value as WorldId)}
      >
        {WORLD_IDS.map((w) => (
          <option key={w} value={w}>
            {destination(w, lang).place}
          </option>
        ))}
      </select>
      <div>
        {(["ball", "cloth"] as Gift[]).map((g) => (
          <button
            type="button"
            key={g}
            aria-pressed={gift === g}
            onClick={() => setGift(g)}
          >
            <GiftArt gift={g} />
            {g === "ball"
              ? msg("旧红球", "Red ball")
              : msg("条纹方巾", "Woven scarf")}
          </button>
        ))}
      </div>
    </fieldset>
  )

  const header = (
    <header className="rw-header">
      <a
        href={import.meta.env.BASE_URL}
        aria-label={msg("回到西界", "Back to Elynear")}
      >
        ‹
      </a>
      <span>ELYNEAR　/　{msg("同行寄送", "TOGETHER")}</span>
      <strong>{id ? id.slice(0, 6).toUpperCase() : "GIFT"}</strong>
    </header>
  )

  const info = (
    <p className="rw-notice" role="status">
      {notice ||
        (failed
          ? msg("连接中断，正在恢复旅途进度。", "Reconnecting…")
          : null)}
    </p>
  )

  let content

  if (!loaded || (!flight && failed))
    content = (
      <div className="rw-sheet">
        <h2>
          {failed
            ? msg("未读到这份邀请", "Invitation unavailable")
            : msg("读取邀请…", "Opening invitation…")}
        </h2>
        {failed && (
          <button onClick={() => setRetry((x) => x + 1)}>
            {msg("重新读取", "Retry")}
          </button>
        )}
      </div>
    )
  else if (!flight)
    content = (
      <>
        <div
          className="rw-portintro"
          style={{
            backgroundImage: `linear-gradient(0deg,#10181bef,transparent 88%),url(${worldPreview(world,true)})`,
          }}
        >
          <WingMark className="rw-wing-start"/>
          <small>01　/　OUTBOUND</small>
          <h1>{msg("一起送它出发", "A gift to send together")}</h1>
          <p>
            {msg(
              "点亮第一处信标，邀三位同行者一起点亮余下三处。",
              "Light the first beacon and invite three others to light the rest.",
            )}
          </p>
        </div>
        <div className="rw-sheet">
          {controls(msg("选择礼物和目的地", "Choose a gift and destination"))}
          <label className="rw-note-input">
            {msg(
              "给同行者的话（公开，可留空）",
              "Note to travellers (public, optional)",
            )}
            <input
              value={message}
              maxLength={60}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={msg(
                "它以前最喜欢追这颗球。",
                "This was her favourite ball.",
              )}
            />
          </label>
          <button className="rw-primary" disabled={busy} onClick={create}>
            {msg("封好礼物，邀请同行", "Seal gift and invite others")}
          </button>
          <p className="rw-fine">
            {msg(
              "邀请链接会显示目的地、礼物、同行人数和你的留言。这里寄送的都是虚拟礼物。",
              "Your invitation shows the destination, gift, number of people and your note. All gifts are virtual.",
            )}
          </p>
          {info}
        </div>
      </>
    )
  else if (screen === "flight") {

    const target = (ownReceipt && flight.returnParcel) || flight
    content = (
      <div className="pp-game pp-flight rw-fly">
        <PostalFlight
          active
          zh={zh}
          calm={calm}
          world={target.world}
          night
          name={target.gift === "cloth" ? msg("条纹方巾","Woven scarf") : msg("旧红球","Red ball")}
          items={[{giftId:target.gift,quantity:1}]}
          captureMode="new"
          onLand={photo => {setDeliveryPhoto(photo ?? "");setScreen("receipt")}}
        />
      </div>
    )
  } else if (screen === "receipt") {
    const cargo = (ownReceipt && flight.returnParcel) || flight,
      site = destination(cargo.world, lang)

    content = (
      <>
        <div className="rw-receipt">
          <img src={deliveryPhoto || routes[cargo.world].plates.close} alt={site.place} />
          {!deliveryPhoto && <i><GiftArt gift={cargo.gift} /></i>}
          <span>{site.door}</span>
        </div>
        <div className="rw-sheet">
          <small>POSTMARK　/　{flight.id.slice(0, 6).toUpperCase()}</small>
          <h2>{deliveryPhoto ? msg("旅途留影", "Journey keepsake") : msg("寄件回执", "Gift receipt")}</h2>
          <p>
            {site.place}　·　
            {ownReceipt
              ? msg("你的回程捎件", "Your return parcel")
              : msg("合寄礼物", "Shared gift")}
          </p>
          {!ownReceipt && flight.wishes.some(Boolean) && <ul className="rw-letters" aria-label={msg("一路同行的祝愿","Wishes along the way")}>
            {flight.wishes.map((wish,i)=>wish && <li key={i}><small>0{i+1}</small>{wishes[wish][zh?0:1]}</li>)}
          </ul>}
          <button className="rw-primary" onClick={() => setScreen("station")}>
            {msg("返回合寄", "Back to shared gift")}
          </button>
        </div>
      </>
    )
  } else if (screen === "redeem")
    content = (
      <div className="rw-sheet rw-booking">
        <small>RETURN POSTAGE　/　{String((me ?? 0) + 1).padStart(2, "0")}</small>
        <h1>{msg("让回程带上一件", "Send something back")}</h1>
        <p>
          {msg(
            "这枚邮票可以捎回一件虚拟礼物，无需再次点亮信标。四处信标点亮后，就能看这段旅途。",
            "The stamp covers one virtual return gift. See its journey when all four beacons are lit.",
          )}
        </p>
        {controls(msg("回程收件地与物件", "Return destination and gift"))}
        <button className="rw-primary" disabled={busy} onClick={redeem}>
          {msg("用掉邮票，捎回礼物", "Use stamp and send gift")}
        </button>
        <button className="rw-minor" onClick={() => setScreen("station")}>
          {msg("稍后再用", "Keep for later")}
        </button>
        {info}
      </div>
    )
  else
    content = (
      <>
        <div className="rw-mission">
          <small>TOGETHER　/　{worldName.planet}</small>
          <h1>
            {full
              ? msg("四处信标都亮了", "Passage open")
              : me === 0
                ? msg("等大家点亮信标", "Awaiting departure")
                : helper
                  ? msg("你的信标亮了", "Your beacon is lit")
                  : msg("一起送它出发", "Send this gift together")}
          </h1>
          <p>
            {worldName.place}　·　{full ? msg("四人同行", "Four travelling together") :
              msg(`还差 ${left} 位同行者`, `${left} more ${left === 1 ? "person" : "people"} needed`)}
          </p>
          {flight.message && (
            <blockquote className="rw-publicnote">{flight.message}</blockquote>
          )}
        </div>
        <FuelPort
          flight={flight}
          sky={worldPreview(flight.world, true)}
          zh={zh}
          busy={busy}
          onFuel={assist}
        />
        <div className="rw-sheet">
          <div className="rw-line">
            <b>
              {full
                ? msg("四人同行", "All four together")
                : msg("已点亮的信标", "Beacons lit")}
            </b>
            <span>{String(flight.count).padStart(2, "0")} / 04</span>
          </div>
          {helper ? (
            <div
              className={"rw-postage " + (flight.returnParcel ? "used" : "")}
            >
              <small>
                ELY　/　RETURN POSTAGE　　№ {String(me + 1).padStart(2, "0")}
              </small>
              <p className="rw-signed">
                {msg("你接通了信标", "You lit beacon")} 0{me + 1}
              </p>
              <h2>
                {flight.returnParcel
                  ? msg("回程礼物已选好", "Your return gift is ready")
                  : msg("给你的一张回程邮票", "Your return postage")}
              </h2>
              <p>
                {flight.returnParcel
                  ? destination(flight.returnParcel.world, lang).place
                  : msg(
                      "可在回程捎一件礼物。四处信标都亮了以后，邮票也能用。",
                      "One virtual return parcel. Valid even after departure.",
                    )}
              </p>
              {flight.returnParcel && full && <button onClick={() => {setDeliveryPhoto("");setOwnReceipt(true); setScreen("flight")}}>
                {msg("查看我的回程投递","See my return delivery")}
              </button>}
              {!flight.returnParcel && (
                <button
                  className="rw-tear"
                  onClick={unseal}
                  onPointerDown={(e) => {
                    tear.current = e.clientX
                    e.currentTarget.setPointerCapture(e.pointerId)
                  }}
                  onPointerMove={(e) => {
                    if (tear.current !== null) {
                      const dx = e.clientX - tear.current
                      e.currentTarget.style.setProperty(
                        "--peel",
                        Math.max(0, Math.min(1, dx / 95)).toString(),
                      )
                      if (dx > 95) unseal()
                    }
                  }}
                  onPointerCancel={(e) => {
                    tear.current = null
                    e.currentTarget.style.removeProperty("--peel")
                  }}
                  onPointerUp={(e) => {
                    tear.current = null
                    e.currentTarget.style.removeProperty("--peel")
                  }}
                >
                  {msg("撕开邮票 · 捎一件　→", "Peel to send　→")}
                </button>
              )}
            </div>
          ) : (
            <p className="rw-desc">
              {me === 0
                ? msg(
                    "礼物已封好。每位同行者点亮一处信标，四处都亮了就出发。",
                    "Your gift is sealed. It sets out when all four beacons are lit.",
                  )
                : full
                  ? msg(
                      "已经有四位同行者了，你也可以一起看。",
                      "All four people have joined. You can watch too.",
                    )
                  : msg(
                      "捎一句祝愿，点亮一处信标。还会得到一枚回程邮票。",
                      "Light one beacon with a wish and receive a return stamp.",
                    )}
            </p>
          )}
          {full && (
            <button className="rw-primary" onClick={() => {setDeliveryPhoto("");setOwnReceipt(false);setScreen("flight")}}>
              {msg("跟着光，去看这段旅途", "Follow the light")}
            </button>
          )}
          {!full && me !== null && (
            <button
              className={"rw-" + (helper ? "minor" : "primary")}
              onClick={share}
            >
              {helper
                ? msg("把邀请递给下一位", "Pass the invitation on")
                : msg("邀请同行 · 分享链接", "Invite a traveller")}
            </button>
          )}
          {full && (
            <button className="rw-minor" onClick={share}>
              {msg("分享这段旅途", "Share this journey")}
            </button>
          )}
          {full && me !== 0 && (
            <a className="rw-minor" href={relayUrl() + "?new=1"}>
              {msg("我也发起一次合寄", "Start my own shared gift")}
            </a>
          )}
          {full && me === 0 && (
            <button
              className="rw-minor"
              onClick={() => {
                createId.current = ""
                setFlight(null)
                setId("")
                history.replaceState(null, "", relayUrl() + "?new=1")
                setScreen("station")
              }}
            >
              {msg("再寄一件", "Send another gift")}
            </button>
          )}
          {manualShare && (
            <label className="rw-link">
              {msg("复制邀请链接", "Copy invitation link")}
              <input
                readOnly
                value={inviteText + " " + relayUrl(id)}
                onFocus={(e) => e.target.select()}
              />
            </label>
          )}
          {info}
          <p className="rw-fine">
            {msg(
              "每次合寄，同一浏览器只能参与一次。邮票仅用于虚拟寄件。",
              "One contribution per browser on each journey. Virtual postage only.",
            )}
          </p>
        </div>
      </>
    )

  return (
    <main className="rw-stage">
      <article
        className="rw-phone"
        aria-label={msg("同行寄送", "Send together")}
      >
        {header}
        {content}
      </article>
    </main>
  )
}
