"""Native Orbit sign-in window. Credentials stay in the local client."""
import asyncio
from pathlib import Path
from PySide6.QtCore import Qt, QUrl
from PySide6.QtGui import QDesktopServices, QIcon, QPainter, QPixmap
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtWidgets import (QApplication, QWidget, QLabel, QPushButton, QLineEdit,
                               QVBoxLayout, QHBoxLayout, QFrame, QScrollArea)

ICONS = {
    "close": '<path d="M6 6l12 12M18 6L6 18"/>',
    "moon": '<path d="M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z"/>',
    "sun": '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
    "lock": '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 5v2"/>',
    "open": '<path d="M6 18L18 6M7 6h11v11"/>',
    "eye": '<path d="M2 12q10-15 20 0-10 15-20 0Z"/><circle cx="12" cy="12" r="3"/>',
    "hide": '<path d="M3 3l18 18M3 9l-1 3q6 9 14 6M8 6q8-3 14 6l-2 3"/>',
    "plane": '<circle cx="12" cy="12" r="12" fill="#299edc" stroke="none"/><path fill="white" stroke="none" d="M5 11.6l12.6-5q1.25-.45 1 1l-2 10.1q-.2 1.1-1.2.5L11 15q-.66-.47.1-1.24l4.6-4.4q.4-.54-.36-.12L9.1 13.2q-.7.43-1.45.17L5 12.52q-1.2-.45 0-.92Z"/>',
    "done": '<circle cx="12" cy="12" r="11" stroke="none" fill="#55d5b8"/><path d="M7 12l3 3 7-7" stroke="#142522"/>',
}


def icon(key, color, size=18):
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="{color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">{ICONS[key]}</svg>'
    pix = QPixmap(size*2, size*2)
    pix.fill(Qt.transparent)
    paint = QPainter(pix)
    QSvgRenderer(svg.encode()).render(paint)
    paint.end()
    pix.setDevicePixelRatio(2)
    return pix


def label(text, style="body"):
    el = QLabel(text)
    el.setTextFormat(Qt.PlainText)
    el.setObjectName(style)
    el.setWordWrap(True)
    return el


def button(text, fn, style="quiet"):
    b = QPushButton(text)
    b.setObjectName(style)
    b.setCursor(Qt.PointingHandCursor)
    b.clicked.connect(fn)
    return b


class Login(QWidget):
    def __init__(self):
        self.app = QApplication.instance() or QApplication(["Orbit"])
        super().__init__()
        self.app.setQuitOnLastWindowClosed(False)
        self.setWindowTitle("DECA · Orbit — Telegram")
        self.setWindowFlags(Qt.Window | Qt.FramelessWindowHint | Qt.WindowMinimizeButtonHint)
        self.setAttribute(Qt.WA_TranslucentBackground)
        logo = QPixmap(str(Path(__file__).with_name("deca-icon.png")))
        self.setWindowIcon(QIcon(logo))
        self.cancelled = self.submitted = False
        self.dark = True
        self.fields = []
        self.eyes = []
        self.done = False
        self.outer = QVBoxLayout(self)
        self.outer.setContentsMargins(0,0,0,0)
        frame = QFrame(objectName="frame")
        self.outer.addWidget(frame)
        self.layout_box = box = QVBoxLayout(frame)
        box.setContentsMargins(22,16,22,22)
        box.setSpacing(0)
        head = QHBoxLayout()
        head.setSpacing(9)
        brand = QLabel()
        brand.setPixmap(logo.scaled(56,56,Qt.KeepAspectRatio,Qt.SmoothTransformation))
        brand.setFixedSize(28,28)
        brand.setScaledContents(True)
        head.addWidget(brand)
        head.addWidget(label("DECA", "brand"))
        head.addWidget(label(" /  Orbit", "product"))
        head.addStretch()
        self.toggle = button("", self.theme, "small")
        self.exit = button("", self.close, "small")
        for b, hint in [(self.toggle, "Сменить тему"), (self.exit, "Закрыть")]:
            b.setFixedSize(30,30)
            b.setToolTip(hint)
            b.setAccessibleName(hint)
            head.addWidget(b)
        box.addLayout(head)
        box.addSpacing(22)
        area = QScrollArea()
        area.setWidgetResizable(True)
        area.setFrameShape(QFrame.NoFrame)
        area.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        content = QWidget()
        area.setWidget(content)
        body = QVBoxLayout(content)
        body.setContentsMargins(6,0,6,0)
        body.setSpacing(0)
        hero = QHBoxLayout()
        hero.setSpacing(14)
        self.mark = QLabel()
        self.mark.setFixedSize(48,48)
        hero.addWidget(self.mark)
        title = QVBoxLayout()
        title.setSpacing(1)
        title.addWidget(label("Telegram", "title"))
        self.subtitle = label("Подключение личного аккаунта", "product")
        title.addWidget(self.subtitle)
        hero.addLayout(title,1)
        body.addLayout(hero)
        body.addSpacing(24)
        steps = QHBoxLayout()
        steps.setSpacing(7)
        self.steps = []
        for i, caption in enumerate(["Приложение", "Телефон", "Подтверждение"]):
            col = QVBoxLayout()
            col.setSpacing(7)
            bar = QFrame()
            bar.setFixedHeight(3)
            text = label(f"0{i+1}   {caption}", "step")
            col.addWidget(bar)
            col.addWidget(text)
            self.steps.append((bar,text))
            steps.addLayout(col,1)
        body.addLayout(steps)
        body.addSpacing(22)
        self.card = QFrame(objectName="card")
        body.addWidget(self.card)
        self.form = QVBoxLayout(self.card)
        self.form.setContentsMargins(18,18,18,18)
        self.form.setSpacing(9)
        self.error = label("", "error")
        self.error.hide()
        body.addWidget(self.error)
        body.addSpacing(16)
        info = QHBoxLayout()
        info.setSpacing(9)
        self.lock = QLabel()
        self.lock.setFixedSize(18,18)
        info.addWidget(self.lock,0,Qt.AlignTop)
        self.security = label("", "hint")
        info.addWidget(self.security,1)
        body.addLayout(info)
        body.addStretch()
        box.addWidget(area,1)
        box.addSpacing(18)
        footer = QHBoxLayout()
        self.cancel = button("Отмена", self.close)
        self.next = button("Продолжить", self.submit, "primary")
        self.next.setMinimumWidth(166)
        footer.addWidget(self.cancel)
        footer.addStretch()
        footer.addWidget(self.next)
        box.addLayout(footer)
        bounds = self.app.primaryScreen().availableGeometry()
        self.setFixedSize(min(498,bounds.width()-12), min(612,bounds.height()-16))
        self.move(bounds.center()-self.rect().center())

    def mousePressEvent(self, e):
        if e.button()==Qt.LeftButton and e.position().y()<65:
            self.windowHandle().startSystemMove()

    def closeEvent(self, e):
        self.cancelled = True
        e.accept()

    def keyPressEvent(self, e):
        if e.key()==Qt.Key_Escape:
            self.close()
        else:
            super().keyPressEvent(e)

    def theme(self):
        self.dark = not self.dark
        self.paint_theme()

    def paint_theme(self):
        page,card,field,text,dim,line,hover,bad = (
            ("#191919","#232323","#151515","#f2f2f2","#b6b6b6","#393939","#343434","#ffa7ab")
            if self.dark else
            ("#f4f4f4","#ffffff","#f8f8f8","#202020","#606060","#dddddd","#e7e7e7","#a32a39"))
        self.setStyleSheet(f"""
            QWidget {{font: 14px "Segoe UI"; color:{text}; background: transparent;}}
            QFrame#frame {{background:{page}; border:1px solid {line}; border-radius:18px}}
            QFrame#card {{background:{card}; border:1px solid {line}; border-radius:15px}}
            QLabel#title {{font-size:25px; font-weight:700}}
            QLabel#brand {{font-size:16px; font-weight:700; letter-spacing:1px}}
            QLabel#product, QLabel#hint {{color:{dim}; font-size:13px}}
            QLabel#field {{font-weight:600; font-size:14px}}
            QLabel#step {{font-size:12px; font-weight:600}}
            QLabel#error {{color:{bad}; padding-top:6px; font-size:13px}}
            QLineEdit {{background:{field}; border:1px solid {line}; border-radius:9px; padding: 0 11px; font-size:15px; selection-background-color:#477998}}
            QLineEdit:focus {{border:1px solid {dim}}}
            QPushButton {{padding:0 15px; min-height:40px; font-weight:600; border:1px solid {line}; border-radius:10px}}
            QPushButton:hover {{background:{hover}}}
            QPushButton#primary {{background:{text}; color:{page}; border-color:{text}}}
            QPushButton#primary:hover {{background:{dim}}}
            QPushButton#primary:disabled {{background:{line};color:{dim};border-color:{line}}}
            QPushButton#small, QPushButton#link {{min-height:24px;padding:0;border:none;color:{dim};font-size:13px}}
            QPushButton#link:hover {{color:{text}; background:transparent;text-decoration:underline}}
            QScrollBar:vertical {{width:5px;background:transparent}}
            QScrollBar::handle:vertical {{background:{line};border-radius:2px}}
        """)
        for b,k in [(self.toggle,"sun" if self.dark else "moon"),(self.exit,"close"),(self.link,"open")]:
            b.setIcon(QIcon(icon(k,dim)))
        for b,edit in self.eyes:
            b.setIcon(QIcon(icon("eye" if edit.echoMode()==QLineEdit.Password else "hide",dim)))
        self.lock.setPixmap(icon("lock",dim))
        self.mark.setPixmap(icon("done" if self.done else "plane",text,48))
        for i,(bar,caption) in enumerate(self.steps):
            bar.setStyleSheet(f"background:{text if i<=self.index else line};border-radius:1px")
            caption.setStyleSheet(f"color:{text if i==self.index else dim}")

    def field(self, title, placeholder, secret):
        edit = QLineEdit()
        edit.setAccessibleName(title)
        edit.setPlaceholderText(placeholder)
        edit.setFixedHeight(42)
        edit.returnPressed.connect(self.submit)
        if secret:
            edit.setEchoMode(QLineEdit.Password)
            eye = button("", lambda:self.reveal(edit), "small")
            eye.setParent(edit)
            eye.setFixedSize(30,30)
            eye.setToolTip("Показать или скрыть")
            eye.setAccessibleName("Показать или скрыть")
            edit.setTextMargins(0,0,30,0)
            self.eyes.append((eye,edit))
        self.fields.append(edit)
        self.form.addWidget(label(title,"field"))
        self.form.addWidget(edit)

    def reveal(self, edit):
        edit.setEchoMode(QLineEdit.Normal if edit.echoMode()==QLineEdit.Password else QLineEdit.Password)
        self.paint_theme()

    def submit(self):
        if not self.next.isEnabled():
            return
        for edit in self.fields:
            if not edit.text():
                self.error.setText("Заполните поле, чтобы продолжить.")
                self.error.show()
                edit.setFocus()
                return
        self.submitted = True

    def page(self, key, detail=""):
        for edit in self.fields:
            edit.clear()
        while self.form.count():
            w=self.form.takeAt(0).widget()
            if w:
                w.hide()
                w.deleteLater()
        self.fields, self.eyes = [], []
        self.error.hide()
        self.submitted = False
        self.done = key=="done"
        self.index = {"app":0,"phone":1,"code":2,"password":2,"done":2,"error":getattr(self,"index",0),"check":0}[key]
        self.link = button("my.telegram.org/apps", lambda:QDesktopServices.openUrl(QUrl("https://my.telegram.org/apps")), "link")
        self.link.setParent(self.card)
        self.link.hide()
        if key=="check":
            self.form.addWidget(label("Проверяем подключение…", "field"))
        elif key=="app":
            self.field("App api_id", "Числовой идентификатор", False)
            self.field("App api_hash", "32 символа", True)
            self.form.addWidget(label("Оба значения находятся в разделе API development tools.", "hint"))
            self.form.addWidget(self.link,0,Qt.AlignLeft)
            self.link.show()
        elif key=="phone":
            self.field("Номер телефона", "+7 000 000 00 00", False)
            self.form.addWidget(label("Укажите номер с кодом страны. Telegram отправит код входа.", "hint"))
        elif key=="code":
            self.field("Код входа", "Введите код из Telegram", True)
            self.form.addWidget(label(f"Номер {detail}. Не пересылайте код другим людям.", "hint"))
        elif key=="password":
            self.field("Облачный пароль", "Пароль двухэтапной проверки", True)
            self.form.addWidget(label("Для этого аккаунта Telegram запросил дополнительную проверку.", "hint"))
        else:
            self.form.addWidget(label("Аккаунт подключён" if self.done else "Вход не завершён","field"))
            self.form.addWidget(label(detail,"body"))
        self.security.setText("Windows шифрует ключи и данные сеанса на этом компьютере. Orbit не сохраняет код входа и пароль.")
        self.cancel.setVisible(key not in ("done","error"))
        self.next.setText({"phone":"Получить код","done":"Готово","error":"Закрыть","password":"Войти"}.get(key,"Продолжить"))
        self.next.setEnabled(key!="check")
        self.paint_theme()
        self.show()
        self.app.processEvents()
        for b, edit in self.eyes:
            b.move(edit.width()-36,6)
            b.show()
        if self.fields:
            self.fields[0].setFocus()

    def busy(self, text):
        self.next.setText(text)
        self.next.setEnabled(False)
        for edit in self.fields:
            edit.setEnabled(False)
        for b, edit in self.eyes:
            edit.setEchoMode(QLineEdit.Password)
            b.hide()

    async def prompt(self, key, detail="", error=""):
        self.page(key, detail)
        if error:
            self.error.setText(error)
            self.error.show()
        while not self.submitted:
            await asyncio.sleep(.025)
        values = [edit.text() for edit in self.fields]
        self.busy("Проверяем…")
        for edit in self.fields:
            edit.clear()
        return values

    async def drive(self, coroutine):
        task = asyncio.create_task(coroutine)
        try:
            while not task.done():
                self.app.processEvents()
                if self.cancelled:
                    task.cancel()
                    break
                await asyncio.sleep(.016)
            await task
        except asyncio.CancelledError:
            pass
        finally:
            self.close()
