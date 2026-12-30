"""Two staff sessions, the local Identity service and an isolated PostgreSQL test schema."""
import json
from pathlib import Path
from subprocess import PIPE, Popen
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None


def capture(p, name):
    for width in (1280, 960, 390, 320):
        p.set_viewport_size(dict(width=width, height=910))
        expect(p.locator('#opsNavDrawer #panels')).to_have_count(int(width <= 960))
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'), (name, width)
        assert p.evaluate("""Array.from(document.querySelectorAll('#queue button, #detailNotice, #progress, #appealNote, #origin'))
            .filter(el=>el.offsetParent).every(el=>el.scrollWidth<=el.clientWidth+1)"""), (name, width)
        if OUT and width in (1280, 320):
            OUT.mkdir(exist_ok=True, parents=True)
            p.evaluate('window.scrollTo(0,0)')
            p.screenshot(path=OUT / f'{name}-{width}.png', full_page=True)
    p.set_viewport_size(dict(width=1280, height=910))


def run(browser, url, password, refs):
    errors = []

    def staff(name):
        page = browser.new_page(viewport=dict(width=1280,height=910))
        page.set_default_timeout(7000)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        page.fill('#username', name)
        page.fill('#password', password)
        page.click('#connect')
        expect(page.locator('#tabReports')).to_be_visible()
        return page

    first = staff('manager')
    second = staff('second')
    first.click('#tabReports')
    expect(first.locator('#queue')).to_contain_text('需换人复核')
    expect(first.locator('#progress')).to_contain_text('另一位审核员')
    expect(first.locator('#queue')).to_contain_text(refs['report'])
    expect(first.locator('#appeal')).to_contain_text(refs['first'])
    expect(first.locator('#reveal')).to_be_hidden()
    expect(first.locator('#submit')).to_be_hidden()
    assert '联系方式' not in first.content()
    capture(first, 'report-issuer')
    first.click('#tabGovernance')
    expect(first.locator('#queue')).to_contain_text('需换人复核')
    expect(first.locator('#detailNotice')).to_contain_text('另一位审核员')
    expect(first.locator('#queue')).to_contain_text(refs['account'])
    expect(first.locator('#metadata')).to_contain_text(refs['account'])
    expect(first.locator('#decision')).to_be_hidden()
    expect(first.locator('#appealNote')).to_be_empty()
    assert '虚构的' not in first.content()
    capture(first, 'account-issuer')

    second.click('#tabReports')
    expect(second.locator('#reveal')).to_be_visible()
    expect(second.locator('#source')).to_be_empty()
    second.click('#reveal')
    expect(second.locator('#note')).to_contain_text('联系方式')
    expect(second.locator('#source')).to_have_text('private content')
    second.select_option('#action', 'restrict_visibility')
    second.select_option('#reason', 'privacy')
    second.fill('#reply', '复核后已限制该内容的展示。')
    expect(second.locator('#impact')).to_contain_text('本次为复核')
    expect(second.locator('#impact')).to_contain_text('本页无法撤回')
    expect(second.locator('#impact')).not_to_contain_text('private content')
    capture(second, 'report-review')
    second.click('#submit')
    expect(second.locator('#consequence')).to_contain_text('不能再次申请复核')
    expect(second.locator('#consequence')).not_to_contain_text('联系方式')
    capture(second, 'report-confirm')
    second.click('#approve')
    expect(second.locator('#notice')).to_contain_text('审核已完成')
    expect(second.locator('#source')).to_be_empty()

    second.click('#tabGovernance')
    expect(second.locator('#appealNote')).to_contain_text('虚构的')
    second.select_option('#choice', 'accept')
    second.fill('#reply', '复核后撤销本次账号处置。')
    capture(second, 'account-review')
    second.set_viewport_size(dict(width=320, height=760))
    second.click('#submit')
    expect(second.locator('#confirm')).to_be_visible()
    second.click('#approve')
    expect(second.locator('#notice')).to_contain_text('决定已提交')
    expect(second.locator('#resolution')).to_contain_text('复核后撤销本次账号处置。')
    capture(second, 'account-outcome')

    first.click('#reload')
    expect(first.locator('#queue button')).to_have_count(0)
    first.click('button[data-status=closed]')
    expect(first.locator('#resolution')).to_contain_text('复核后撤销本次账号处置。')
    expect(first.locator('#appealNote')).to_be_empty()
    assert '虚构的' not in first.content()
    assert not errors, errors


if __name__ == '__main__':
    with TemporaryDirectory() as root, sync_playwright() as pw:
        node = Popen(['node', 'test/visual/review-server.mjs', root],
                     cwd=ROOT / 'backend/services/identity', stdin=PIPE, stdout=PIPE)
        try:
            info = json.loads(node.stdout.readline())
            browser = pw.chromium.launch()
            try:
                run(browser, info['url'].rstrip('/'), info['pass'], info['refs'])
                node.stdin.write(b'verify\n')
            finally:
                browser.close()
        finally:
            node.stdin.close()
            result = node.wait(timeout=10)
        assert result == 0
        print('PASS two staff sessions, independent report and account appeals, restricted evidence, user outcomes and 4 widths')
