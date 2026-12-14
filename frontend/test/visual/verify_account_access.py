"""Exercise account access in the service build with isolated API fixtures."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import UUID, uuid4
import sys
from playwright.sync_api import expect, sync_playwright
from verify_auth import StaticApp


def verify(browser, origin, locale, width, height, screenshots):
    page = browser.new_page(viewport={"width": width, "height": height}, locale=locale,
                            is_mobile=True, has_touch=True, reduced_motion="reduce")
    page.set_default_timeout(5500)
    get = page.locator
    writes, errors = [], []
    slow_phone, deferred = False, []
    page.on("pageerror", lambda error: errors.append(str(error)))
    policy = {"revision": 1, "channels": ["account", "guest"], "preferred": "account",
              "maintenance": False, "registration": "open", "resetEnabled": False}
    receipt = "-".join(["C8A1"]*8)
    assigned = "ely-141b-e351-3d42-e0f1"

    def route(r):
        req = r.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + "/"):
            return r.abort()
        if not path.startswith("/v1/"):
            return r.continue_()
        if path == "/v1/sessions/current":
            return r.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
        if path == "/v1/auth/providers":
            assert req.headers["x-xijie-login-version"] == "2"
            return r.fulfill(json={"data": [], "meta": {"loginPolicy": policy}})
        if path == "/v1/auth/password-policy" and slow_phone:
            deferred.append(r)
            return
        if path == "/v1/auth/password-policy" and ("password" in policy["channels"] or "sms" in policy["channels"]):
            return r.fulfill(json={"data":{"enabled":"password" in policy["channels"],"smsEnabled":"sms" in policy["channels"],"resetEnabled":True,
                "policy":{"minimumLength":8,"maximumLength":256,"minimumCharacterTypes":1,
                          "asciiOnly":True,"rejectsPwned":True,"rejectsRepetition":True,"rejectsUserInfo":True}}})
        if path == "/v1/auth/password-attempts":
            assert req.post_data_json["phone"] in ("13800138000","2025550118")
            assert len(req.post_data_json["acceptedTerms"]) == 64
            writes.append("phone")
            return r.fulfill(status=401,json={"error":{"code":"AUTH_INVALID_CREDENTIALS"}})
        if path.startswith('/v1/auth/account/'):
            assert req.headers["x-xijie-platform"] == "web"
            assert UUID(req.headers["idempotency-key"]).version == 4
            assert req.method == "POST"
            body = req.post_data_json
            name = path.split("/")[-1]
            writes.append(name)
            if name in ["login", "register"]:
                assert len(body["acceptedTerms"]) == 64
            if name == "login":
                assert body["purpose"] == "sign_in"
                return r.fulfill(status=401, json={"error": {"code": "AUTH_INVALID_CREDENTIALS"}})
            if name == "email-code":
                assert body["identifier"] == "example@example.org"
                return r.fulfill(json={"data": {"status": "sent"}})
            assert name in ["recover", "register"]
            if name == "recover":
                assert body["code"] == receipt
            result = {"status": "reset" if name=="recover" else "verified", "recoveryCode": receipt}
            if name=="register":
                if "email" in policy["channels"]:
                    assert body["identifier"] == "example@example.org" and body["code"] == "556677"
                else:
                    assert "identifier" not in body and "code" not in body
                    result["assignedIdentifier"]=assigned
            return r.fulfill(json={"data":result})
        return r.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})

    def capture(name):
        assert get(".auth-form").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        if screenshots:
            page.screenshot(path=screenshots / f"{locale}-{name}.png")

    page.route("**/*", route)
    page.goto(origin)
    expect(get(".auth-account-start")).to_be_visible()
    expect(get(".auth-guest-links")).to_be_visible()
    capture("start")
    get(".auth-account-start").tap()
    id_field = get("[name=identifier]")
    password = get("[name=password]")
    submit = get(".auth-account-form [type=submit]")
    expect(id_field).to_have_attribute("placeholder","西界账号" if locale=="zh-CN" else "Elynear ID")
    capture("login")
    for unavailable in ["13800138000","linked@example.org"]:
        id_field.fill(unavailable)
        password.fill("not submitted")
        submit.tap()
        expect(get(".auth-account-form [role=alert]")).to_contain_text("西界账号" if locale=="zh-CN" else "Elynear ID")
    assert not writes
    id_field.fill("sample-user")
    password.fill("12345678")
    submit.tap()
    expect(get(".auth-agreement")).to_have_attribute("aria-checked", "false")
    assert not writes
    get(".auth-agreement").tap()
    submit.tap()
    expect(get(".auth-account-form [role=alert]")).to_be_visible()
    expect(password).to_have_value("12345678")
    get(".auth-account-form .auth-accent").first.tap()
    expect(id_field).to_have_value("sample-user")
    get("[name=code]").fill(receipt)
    password.fill("sample new password")
    submit.tap()
    expect(get(".auth-account-receipt code")).to_have_text(receipt)
    get(".auth-account-receipt button").last.tap()
    expect(get("[autocomplete=current-password]")).to_be_visible()
    get("[data-account-register]").tap()
    expect(id_field).to_have_count(0)
    password.fill("12345678")
    submit.tap()
    expect(get(".auth-account-form [role=alert]")).to_have_text("这个密码太容易猜，请换一个。" if locale=="zh-CN" else "This password is too easy to guess. Choose a different one.")
    assert "register" not in writes
    password.fill("wildfern")
    capture("register")
    submit.tap()
    expect(get(".auth-account-receipt code")).to_have_text([assigned,receipt])
    expect(page.get_by_role("button",name="复制西界账号" if locale=="zh-CN" else "Copy Elynear ID",exact=True)).to_be_visible()
    capture("receipt")
    assert not page.evaluate("JSON.stringify(localStorage)+JSON.stringify(sessionStorage)").count(receipt)
    assert writes == ["login", "recover", "register"]
    policy.update(channels=["account","email","guest"])
    page.reload()
    get(".auth-account-start").tap()
    get("[data-account-register]").tap()
    expect(id_field).to_have_attribute("placeholder","邮箱" if locale=="zh-CN" else "Email")
    id_field.fill("a..b@example.org")
    get("button").filter(has_text="发送验证码" if locale=="zh-CN" else "Send code").tap()
    expect(get(".auth-account-form [role=alert]")).to_be_visible()
    assert "email-code" not in writes
    id_field.fill("example@example.org")
    get(".auth-agreement").tap()
    get("button").filter(has_text="发送验证码" if locale=="zh-CN" else "Send code").tap()
    expect(get(".auth-account-form [role=status]")).to_be_visible()
    get("[name=code]").fill("556677")
    password.fill("sample email registration")
    capture("email")
    submit.tap()
    expect(get(".auth-account-receipt code")).to_have_text(receipt)
    assert writes[-2:] == ["email-code", "register"]
    # Identity may have no phone connection. Its request must never delay
    # independent sign-in, guest entry or the preferred registration tab.
    slow_phone=True
    policy.update(preferred="email")
    page.reload(wait_until="domcontentloaded")
    expect(get(".auth-guest-links button")).to_be_visible()
    get(".auth-account-start").tap()
    get("[data-account-register]").tap()
    expect(id_field).to_have_attribute("type","email")
    assert len(deferred)==1
    deferred.pop().fulfill(status=503,json={"error":{"code":"AUTH_PROVIDER_UNAVAILABLE"}})
    slow_phone=False
    get(".auth-back").tap()
    id_field.fill("123@example.org")
    get(".auth-account-form .auth-accent").first.tap()
    page.get_by_text("使用恢复码" if locale=="zh-CN" else "Use recovery code",exact=True).tap()
    get("[name=code]").fill(receipt)
    password.fill("sample email recovery")
    submit.tap()
    expect(get(".auth-account-receipt code")).to_have_text(receipt)
    assert writes[-1]=="recover"
    policy.update(channels=["account","email","guest","password"])
    page.reload()
    get(".auth-account-start").tap()
    expect(id_field).to_have_attribute("placeholder","手机号或邮箱" if locale=="zh-CN" else "Phone number or email")
    id_field.fill("13800138000" if locale=="zh-CN" else "2025550118")
    expect(id_field).to_have_attribute("inputmode","tel")
    password.fill("sample phone test")
    get(".auth-agreement").tap()
    submit.tap()
    expect(get(".auth-account-form [role=alert]")).to_be_visible()
    assert writes[-1]=="phone"
    # A password-first policy uses the same mixed identifier field; registration
    # with a typed phone opens the ordinary SMS entry and sends nothing yet.
    policy.update(preferred="password",channels=["account","email","guest","password","sms"])
    page.reload()
    expect(id_field).to_have_attribute("placeholder","手机号或邮箱" if locale=="zh-CN" else "Phone number or email")
    phone="13800138000" if locale=="zh-CN" else "2025550118"
    id_field.fill(phone)
    previous=len(writes)
    get("[data-account-register]").tap()
    expect(get(".auth-sms input.auth-phone")).to_have_value(phone)
    assert len(writes)==previous
    policy.update(preferred="account",channels=["account","sms"])
    page.reload()
    get(".auth-account-start").tap()
    id_field.fill(phone)
    password.fill("not submitted")
    submit.tap()
    expect(get(".auth-account-form [role=alert]")).to_contain_text("短信验证码" if locale=="zh-CN" else "SMS verification")
    get(".auth-account-form").get_by_role("button",name="使用验证码登录" if locale=="zh-CN" else "Use a verification code").tap()
    expect(get(".auth-sms input.auth-phone")).to_have_value(phone)
    assert len(writes)==previous
    policy.update(registration="closed", channels=["email"], preferred="email")
    page.reload()
    get(".auth-account-start").tap()
    expect(get("[data-account-register]")).to_have_count(0)
    expect(id_field).to_have_attribute("type", "email")
    assert not errors, errors
    page.close()


def devices(browser, origin, screenshots):
    page = browser.new_page(viewport={"width": 390, "height": 844}, locale="zh-CN", reduced_motion='reduce')
    page.set_default_timeout(6000)
    get = page.locator
    account, session, other = [str(uuid4()) for _ in range(3)]
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    ready = False
    mail_ready, linked, delayed = False, False, False
    rows = [{"id": id_, "current": id_ == session, "platform": plat, "createdAt": "2026-12-09T10:00:00Z",
             "expiresAt": "2099-12-10T11:00:00Z"} for id_, plat in [(session, "web"), (other, "ios")]]

    def route(r):
        nonlocal ready, linked, delayed
        req = r.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + "/"):
            return r.abort()
        if not path.startswith("/v1/"):
            return r.continue_()
        if path.startswith("/v1/sessions/devices") or path.startswith("/v1/auth/account/"):
            assert req.headers["x-xijie-expected-session"] == session
        if path == "/v1/sessions/current":
            data = {"id": session, "accountId": account, "expiresAt": "2099-12-10T11:00:00Z"}
        elif path == "/v1/accounts/me":
            data = {"id": account, "displayName": "Ari"}
        elif path == "/v1/accounts/me/authentication":
            assert req.headers["x-xijie-platform"] == "web"
            if delayed:
                delayed=False
                return r.fulfill(status=503,json={"error":{"code":"UNAVAILABLE"}})
            local={"identifier":"sample-user","canBindEmail":mail_ready and not linked}
            if linked:
                local["email"]="verified@example.org"
            data = {"account":local, "password":{"canManage":False,"phoneBound":False,"maskedPhone":None},
                    "reauthenticationMethods":{"account":True,"sms":False,"social":[]}}
        elif path == "/v1/auth/account/bind-code":
            assert UUID(req.headers["idempotency-key"]).version == 4
            assert req.post_data_json == {"identifier":"verified@example.org"}
            writes.append(path)
            data = {"status":"sent"}
        elif path == "/v1/auth/account/bind":
            assert UUID(req.headers["idempotency-key"]).version == 4
            assert req.post_data_json=={"identifier":"verified@example.org","code":"123456","currentPassword":"sample-password"}
            writes.append(path)
            if writes.count(path)==1:
                return r.fulfill(status=409,json={"error":{"code":"AUTH_IDENTIFIER_TAKEN"}})
            linked=delayed=True
            data={"status":"bound"}
        elif path == "/v1/sessions/devices":
            data = {"devices":rows,"canRevoke":ready}
        elif path == "/v1/auth/account/reauthenticate":
            assert req.post_data_json == {"password":"sample-password"}
            writes.append(path)
            ready = True
            data = {"status":"reauthenticated"}
        elif path == "/v1/sessions/devices/"+other:
            assert ready and req.method=="DELETE"
            writes.append(path)
            rows.pop()
            data = {"status":"revoked"}
        elif path == "/v1/auth/account/change":
            assert req.post_data_json == {"currentPassword":"sample-password","password":"a new password"}
            writes.append(path)
            data = {"status":"reset","recoveryCode":"-".join(["D28A"]*8)}
        else:
            return r.fulfill(status=503,json={"error":{"code":"UNAVAILABLE"}})
        r.fulfill(json={"data":data})
    page.route("**/*", route)
    page.goto(origin)
    get(".app-bottom-nav button").last.click()
    get(".me-edit").click()
    expect(page.get_by_text("密码与恢复码",exact=True)).to_be_visible()
    expect(page.get_by_text("绑定邮箱",exact=True)).to_have_count(0)
    page.get_by_text("登录设备",exact=True).click()
    expect(get(".me-panel-content")).to_contain_text("当前设备")
    if screenshots:
        page.screenshot(path=screenshots / 'devices.png')
    page.get_by_role("button",name="退出",exact=True).click()
    get("[autocomplete=current-password]").fill("sample-password")
    page.get_by_role("button",name="验证身份",exact=True).click()
    page.get_by_role("button",name="退出",exact=True).click()
    assert writes==["/v1/auth/account/reauthenticate"]
    page.get_by_role("button",name="确认退出",exact=True).click()
    expect(get(".me-panel-content")).to_contain_text("该设备已退出登录")
    expect(get(".me-panel-content")).not_to_contain_text("iOS")
    mail_ready=True
    get(".me-panel-heading button").click()
    page.get_by_text("绑定邮箱",exact=True).click()
    get("[name=email]").fill("verified@example.org")
    page.get_by_text("发送验证码",exact=True).click()
    expect(get(".me-panel-content [role=status]")).to_be_visible()
    get("[name=code]").fill("123456")
    get("[name=currentPassword]").fill("sample-password")
    if screenshots:
        page.screenshot(path=screenshots / "bind.png")
    page.get_by_text("验证并绑定",exact=True).click()
    expect(get(".me-panel-content [role=alert]")).to_contain_text("不会自动合并")
    expect(get("[name=currentPassword]")).to_have_value("sample-password")
    page.get_by_text("验证并绑定",exact=True).click()
    expect(get(".me-panel-content [role=alert]")).to_contain_text("刷新确认")
    page.get_by_text("刷新绑定状态",exact=True).click()
    expect(get(".me-panel-content [role=status]")).to_contain_text("verified@example.org")
    page.get_by_text("完成",exact=True).click()
    expect(get(".me-panel-content")).to_contain_text("verified@example.org")
    expect(page.get_by_text("绑定邮箱",exact=True)).to_have_count(0)
    page.get_by_text("密码与恢复码",exact=True).click()
    get("[autocomplete=current-password]").fill("sample-password")
    get("[autocomplete=new-password]").fill("a new password")
    get(".auth-account-form button[type=submit]").click()
    expect(get(".auth-account-receipt code")).to_be_visible()
    assert writes==["/v1/auth/account/reauthenticate","/v1/sessions/devices/"+other,
                    "/v1/auth/account/bind-code","/v1/auth/account/bind","/v1/auth/account/bind","/v1/auth/account/change"]
    assert not errors, errors
    page.close()


def passwordless(browser, origin, locale, registration, outcome):
    zh = locale == "zh-CN"
    text = lambda cn, en: cn if zh else en
    page = browser.new_page(viewport={"width": 320, "height": 680}, locale=locale,
                            is_mobile=True, has_touch=True, reduced_motion="reduce")
    page.set_default_timeout(5500)
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    account, session, other = [str(uuid4()) for _ in range(3)]
    addr, ticket, receipt = "user@example.org", "A"*43, "-".join(["AB34"]*8)
    signed_in, proof = False, False

    def route(r):
        nonlocal signed_in, proof
        req = r.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin+"/"): return r.abort()
        if not path.startswith("/v1/"): return r.continue_()
        if path == "/v1/auth/providers":
            return r.fulfill(json={"data":[],"meta":{"loginPolicy":{
                "revision":3,"channels":["account","email"],"preferred":"email","registration":registration,
                "resetEnabled":False,"maintenance":False,"passwordlessEmail":True,
            }}})
        if path == "/v1/sessions/current":
            if not signed_in: return r.fulfill(status=401,json={"error":{"code":"UNAUTHENTICATED"}})
            data = {"id":session,"accountId":account,"expiresAt":"2099-12-10T11:00:00Z"}
        elif path=="/v1/policies/current" and outcome=="unavailable":
            notice_locale = "zh-CN" if zh else "en"
            data=[{"id":other,"kind":"privacy_notice","version":1,"publicContact":"help@reunion.chat",
                   "documentUrl":f"/v1/policies/{other}/1?locale={notice_locale}"}]
        elif path == "/v1/accounts/me":
            data = {"id":account,"displayName":"Ari"}
        elif path == "/v1/accounts/me/authentication":
            data = {"password":{"canManage":False,"phoneBound":False,"maskedPhone":None},
                    "account":{"identifier":addr,"email":addr,"hasPassword":False},
                    "reauthenticationMethods":{"sms":False,"social":[],"email":True,"account":False}}
        elif path == "/v1/sessions/devices":
            data = {"canRevoke":proof,"devices":[{"id":d,"platform":"web","current":d==session,
                    "createdAt":"2026-01-01T00:00:00Z","expiresAt":"2099-12-10T11:00:00Z"} for d in (session, other)]}
        elif path.startswith("/v1/auth/account/"):
            name = path.split("/")[-1]
            assert UUID(req.headers["idempotency-key"]).version == 4
            writes.append(name)
            body = req.post_data_json
            data = {"status":"sent"}
            if name == "email-code": assert body == {"identifier":addr,"purpose":"login"}
            elif name in ("email-login","email-create","email-link"):
                assert len(body["acceptedTerms"])==64 and body["purpose"]=="sign_in" and body["identifier"]==addr
                if name == "email-login":
                    assert body["code"]=="215698"
                    if outcome=="unavailable":
                        return r.fulfill(status=409,json={"error":{"code":"AUTH_EMAIL_SIGNIN_UNAVAILABLE","message":"internal-detail-must-not-appear"}})
                    if outcome=="return": signed_in=True;data={"status":"verified"}
                    else: data={"status":"choice","ticket":ticket}
                else:
                    assert body["ticket"]==ticket and name=="email-"+outcome
                    if name=="email-link":
                        assert body["accountIdentifier"]=="sample-user"
                        if body["password"]!="old-password":
                            return r.fulfill(status=401,json={"error":{"code":"AUTH_INVALID_CREDENTIALS"}})
                    signed_in=True
                    data={"status":"verified"}
                    if name=="email-create": data["recoveryCode"]=receipt
            elif name in ("email-set-code","email-reauth-code","email-set-password","email-reauthenticate"):
                assert req.headers["x-xijie-expected-session"]==session
                if name.endswith("-code"): assert body=={}
                elif name=="email-reauthenticate":
                    assert body=={"code":"123456"};proof=True;data={"status":"reauthenticated"}
                else:
                    assert body=={"password":"fresh-orchid","code":"456789"}
                    data={"status":"reset","recoveryCode":receipt}
            else: raise AssertionError(name)
        else: return r.fulfill(status=503,json={"error":{"code":"UNAVAILABLE"}})
        return r.fulfill(json={"data":data})

    page.route("**/*",route)
    page.goto(origin)
    button=lambda name:page.get_by_role("button",name=name,exact=True)
    submit=page.locator(".auth-account-form button[type=submit]")
    button(text("使用邮箱继续","Continue with email")).tap()
    page.locator("[name=email]").fill(addr)
    submit.tap()
    assert not writes
    page.get_by_role("checkbox").tap()
    submit.tap()
    expect(page.locator("[name=code]")).to_be_visible()
    expect(page.locator("[type=password]")).to_have_count(0)
    page.locator("[name=code]").fill("215698")
    submit.tap()
    if outcome=="unavailable":
        expect(page.locator(".auth-account [role=status]")).to_have_text(text("暂时无法通过邮箱登录","Email sign-in is unavailable"))
        expect(page.locator(".auth-account")).not_to_contain_text("internal-detail-must-not-appear")
        expect(page.locator(".auth-account")).not_to_contain_text(addr)
        expect(page.locator("[name=code]")).to_have_count(0)
        expect(page.locator(".auth-account button")).to_have_count(3)
        expect(button(text("查看登录方式","View sign-in options"))).to_be_visible()
        button(text("联系支持","Contact support")).tap()
        expect(page.locator(".auth-account a")).to_have_attribute("href","mailto:help@reunion.chat")
        button(text("使用密码登录","Use a password")).tap()
        expect(page.locator("[autocomplete=current-password]")).to_be_visible()
        assert writes==["email-code","email-login"] and not signed_in and not errors
        page.close()
        return
    if outcome != "return":
        link=button(text("绑定已有西界账号","Link your existing Elynear account"))
        expect(link).to_be_visible()
        assert writes == ["email-code","email-login"] and not signed_in
        assert not page.evaluate("JSON.stringify([localStorage,sessionStorage])").count(ticket)
        if registration == "closed": expect(button(text("创建新账号","Create a new account"))).to_have_count(0)
        if outcome == "link":
            link.tap()
            page.locator(".auth-back").tap()
            expect(link).to_be_visible()
            link.tap()
            page.locator("[name=accountIdentifier]").fill("sample-user")
            page.locator("[name=password]").fill("wrong")
            submit.tap()
            expect(page.locator(".auth-account-form [role=alert]")).to_be_visible()
            assert not signed_in
            page.locator("[name=password]").fill("old-password")
            submit.tap()
        else:
            submit.tap()
            expect(page.locator(".auth-account-receipt code")).to_have_text(receipt)
            page.locator(".auth-account-receipt button").last.tap()
    expect(page.locator(".app-bottom-nav")).to_be_visible()
    if outcome=="create":
        page.locator(".app-bottom-nav button").last.tap()
        page.locator(".me-edit").tap()
        page.get_by_text(text("登录设备","Signed-in devices"),exact=True).tap()
        button(text("退出","Sign out")).tap()
        button(text("获取邮箱验证码","Send an email code")).tap()
        page.locator("[name=code]").fill("123456")
        button(text("验证身份","Verify identity")).tap()
        expect(page.locator(".me-panel-content")).to_contain_text(text("当前设备","This device"))
        page.locator(".me-panel-heading button").tap()
        button(text("设置登录密码","Set a sign-in password")).tap()
        button(text("获取邮箱验证码","Send an email code")).tap()
        page.locator("[name=code]").fill("456789")
        page.locator("[name=password]").fill("fresh-orchid")
        button(text("设置密码","Set password")).tap()
        expect(page.locator(".auth-account-receipt code")).to_have_text(receipt)
        assert writes[-4:]==["email-reauth-code","email-reauthenticate","email-set-code","email-set-password"]
    assert not errors,errors
    page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    shots = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    assert (root / "index.html").is_file()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            origin = f"http://127.0.0.1:{server.server_port}"
            verify(browser, origin, "zh-CN", 390, 844, shots)
            verify(browser, origin, "en-US", 320, 568, shots)
            devices(browser, origin, shots)
            passwordless(browser,origin,"en-US","open","create")
            passwordless(browser,origin,"zh-CN","closed","link")
            passwordless(browser,origin,"en-US","closed","return")
            passwordless(browser,origin,"zh-CN","open","unavailable")
            print("Account access UX passed in zh-CN and en-US.")
        finally:
            browser.close()
            server.shutdown()
