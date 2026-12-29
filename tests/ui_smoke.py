from playwright.sync_api import sync_playwright
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
import threading,os
os.chdir("dist")
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),Quiet)
threading.Thread(target=server.serve_forever,daemon=True).start()
url='http://127.0.0.1:'+str(server.server_port)+'/#'
with sync_playwright() as p:
 b=p.chromium.launch(channel='msedge',headless=True)
 page=b.new_page(viewport={'width':760,'height':540})
 page.set_default_timeout(12000)
 page.on("pageerror",lambda error:print("Error",error))
 page.goto(url+"hub")
 page.locator("aside button").filter(has_text="自命不凡").first.click()
 page.locator('button[title*="立即手动刷新"]').wait_for()
 for w,h in [(760,540),(1080,740),(1440,900)]:
  page.set_viewport_size({"width":w,"height":h})
  page.wait_for_timeout(220)
  print("market",w,page.evaluate("""()=>{const main=document.querySelector("main");return [main.clientWidth,main.scrollWidth,main.innerText.slice(0,115),[...main.querySelectorAll('button,select')].filter(el=>el.getBoundingClientRect().x<main.getBoundingClientRect().x).length]}"""))
  assert not page.get_by_text('测试连通性').count()
  assert page.evaluate('()=>document.querySelector("main").scrollWidth<=document.querySelector("main").clientWidth+1')
 note=page.evaluate("()=>JSON.parse(localStorage.bq_portable_preview_v1).notes[0]")
 page.goto(url+"note/"+note['id'])
 page.locator('[title*="切换编辑"]').first.click()
 page.set_viewport_size({"width":390,"height":440})
 ta=page.locator('textarea').first
 ta.fill('图片前的文字')
 def paste_image(t):
  t.evaluate("""el=>{const c=document.createElement('canvas');c.width=200;c.height=80;const g=c.getContext('2d');g.fillStyle='#109077';g.fillRect(0,0,200,80);const bytes=Uint8Array.from(atob(c.toDataURL().split(',')[1]),x=>x.charCodeAt(0));const d=new DataTransfer();d.items.add(new File([bytes],'example.png',{type:'image/png'}));el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:d}));}""")
 paste_image(ta)
 page.locator("textarea").nth(1).wait_for()
 page.wait_for_function("document.images.length && document.images[0].naturalWidth === 200")
 print("inline",page.evaluate("()=>[document.activeElement.tagName,[...document.images].map(im=>im.naturalWidth),[...document.querySelectorAll('textarea')].map(t=>[t.value,t.offsetHeight])]"))
 assert page.locator('img').first.evaluate('e=>e.naturalWidth')==200
 page.keyboard.insert_text("继续记录")
 paste_image(page.locator('textarea').last)
 page.locator('textarea').nth(2).wait_for()
 page.wait_for_function("""JSON.parse(localStorage.bq_portable_preview_v1).notes[0].content.split('../assets/').length === 3""")
 print("two images",page.locator('textarea').evaluate_all('els=>els.map(e=>e.value)'))
 assert page.locator('textarea').nth(1).input_value()=='继续记录'
 assert page.locator('img').count()==2
 page.set_viewport_size({"width":1080,"height":740})
 page.goto(url+'hub')
 page.locator('main').get_by_text('图片前的文字',exact=False).first.scroll_into_view_if_needed()
 print("cards",page.locator("main").inner_text()[:320])
 page.locator("main img").first.wait_for(state="attached")
 page.wait_for_function("document.querySelector('main img')?.naturalWidth === 200")
 print("hub",page.locator("main img").count(),page.locator("main").inner_text()[:270])
 assert page.locator("main img").count()>=1
 assert '../assets/' not in page.locator("main").inner_text()
 page.goto(url+"note/"+note['id'])
 page.wait_for_function("document.images.length === 2")
 assert page.locator('img').count()==2
 print("PASS: reopen shows both images")
 b.close()
server.shutdown()
