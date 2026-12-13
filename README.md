# Bakım Kapısı

Bu servis bir projenin alan adının önünde durur:

- **Ziyaretçi** hangi adrese giderse gitsin "yapım aşamasında" sayfasını görür.
  Sayfada spam korumalı bir iletişim formu vardır.
- **Ekip üyesi** sayfadaki "Giriş" bağlantısından kullanıcı adı ve şifresiyle
  girer; o andan sonra aynı adreste arkadaki yazılımı normal şekilde kullanır.
- Proje hazır olunca tek bir ayarla (`GATE_ENABLED=false`) kapı kalkar.

Kapı, arkadaki yazılımın koduna dokunmaz; hangi dille yazıldığı önemli değildir.

Kapının kendi adresleri hep `/_gate/` ile başlar:

| Adres | Ne işe yarar |
|---|---|
| `/_gate/login` | Giriş ekranı |
| `/_gate/logout` | Çıkış |
| `/_gate/submissions` | Gelen form gönderimleri (giriş gerekir) |
| `/_gate/submissions.csv` | Gönderimlerin CSV dosyası (giriş gerekir) |
| `/_gate/health` | Servisin ayakta olup olmadığı (Coolify kullanır) |

---

## 1. Model (görünüm) seçimi

Depoda birden fazla dal vardır:

- **`main` (çekirdek):** Kapının kendisi. **Bu dalda `theme/` klasörü yoktur**,
  yani tek başına yayınlanamaz. Yayınlanırsa servis "Tema klasörü bulunamadı"
  diyerek durur.
- **`model/klasik`:** Bugünkü sayfanın elden geçirilmiş hali. Koyu ve açık görünümü var.
- **`model/geri-sayim`:** Açılış tarihine geri sayan model (`LAUNCH_DATE` ile).

Model dalları çekirdekten `git merge main` ile güncellenir; bu, çekirdekteki
değişiklikler `main` dalına birleştirildikten sonra yapılır (bölüm 12).

Coolify'da yayınlanacak olan her zaman bir **`model/...`** dalıdır.
Temanın `assets/` dosyaları küçük tutulmalıdır: kapı, okumayı 30 saniye
durduran bağlantıyı keser ve çok yavaş bir bağlantıda büyük bir dosya bu
sınıra takılabilir.
Proje adı, e-posta, konumlar, vurgu rengi ve metinler ortam ayarından değişir;
her proje için ayrı dal açmaya gerek yoktur.

---

## 2. Coolify'da kurulum (adım adım)

Aşağıdaki adımlar her proje için bir kez yapılır.

> Tırnak içindeki menü adları ("+ New", "Storages", "Domains", "Terminal" gibi)
> Coolify'ın sürümüne göre biraz farklı olabilir; aynı işi gören bölümü arayın.

1. **Yeni uygulama oluşturun.** Projenin bulunduğu Coolify projesinde
   "+ New" → bu depoyu seçin.
2. **Dalı seçin.** Branch olarak `model/klasik` ya da `model/geri-sayim` yazın
   (`main` değil).
3. **Yapı türü:** Dockerfile. Port: `3000`.
4. **Ortam ayarlarını girin** (Environment Variables). En azından:
   - `UPSTREAM_URL` – arkadaki yazılımın **iç** adresi (aşağıdaki 7. adıma bakın)
   - `GATE_USERS` – kullanıcılar (bkz. bölüm 3)
   - `SESSION_SECRET` – en az 32 karakterlik rastgele metin. Üretmek için kendi
     bilgisayarınızda ya da Coolify terminalinde `openssl rand -base64 48`
     komutunu çalıştırıp çıkan satırı kopyalayın. Örnek metinler ya da tek bir
     karakterin tekrarı (ör. `aaaa...`) kabul edilmez.
   - `PROJECT_NAME` – sayfada görünecek proje adı

   Bütün ayarların listesi bölüm 11'deki tablodadır. `.env.example` dosyasında
   `GATE_USERS` ve `SESSION_SECRET` bilerek boştur: bu ikisini siz doldurmadan,
   `UPSTREAM_URL` verilmişse servis başlamaz. Böylece örnek dosya kopyalanıp
   olduğu gibi kullanılsa bile kapı açık kalmaz.
5. **Kalıcı depolama ekleyin.** "Storages" bölümünden bir **volume** ekleyin
   (sunucudaki bir klasörü bağlama/"bind mount" değil), hedef klasör `/data`
   olsun. Form kayıtları burada durur; eklenmezse her yeniden yayında kayıtlar
   silinir. Volume olması önemlidir: kapı güvenlik için yönetici (root) olmayan
   bir kullanıcıyla çalışır ve sunucuda root'a ait bir klasöre yazamaz;
   Coolify'ın volume'u ise ilk açılışta kapının yazabileceği şekilde oluşur.
6. **Alan adını kapıya taşıyın.** Projenin alan adını (ör. `https://ornek.com`)
   arkadaki yazılımdan silip kapı uygulamasının "Domains" alanına yazın.
7. **Arkadaki yazılımın dışarıya açık alan adını kaldırın.** Yazılımın kendi
   alan adı açık kalırsa insanlar kapıyı dolanıp doğrudan ona gidebilir.
   Yazılımın "Domains" alanını boşaltın. Kapı yazılıma Coolify'ın iç ağından
   ulaşır: `UPSTREAM_URL` olarak yazılımın iç adresini ve iç portunu yazın,
   ör. `http://uygulama-konteyner-adi:8080`. İç ad, yazılımın Coolify
   sayfasında konteyner adı olarak görünür. Kapı ile yazılım aynı sunucuda ve
   aynı Coolify ağında olmalıdır.
   Arkadaki yazılım artık önünde bir vekil sunucu (proxy) daha görür: kendi
   ayarlarında güvendiği vekil sayısı (ör. "trust proxy") varsa bir artırın.
8. **Yayınlayın (Deploy).** Sonra:
   - Tarayıcıda alan adını açın → bakım sayfası gelmeli.
   - `/_gate/login` ile giriş yapın → arkadaki yazılım açılmalı.
   - Gizli pencerede (giriş yapmadan) bir alt adres deneyin, ör. `/api/` →
     yine bakım sayfası gelmeli.

> Arkada henüz yazılım yoksa `UPSTREAM_URL` boş bırakılır. Kapı o zaman
> yalnızca bakım sayfası + form olarak çalışır, sayfa 200 koduyla döner ve
> "Giriş" bağlantısı görünmez. Kullanıcı tanımlıysa `/_gate/login` adresi
> elle yazılarak giriş yapılır ve gönderim listesi açılır.

Servis tek bir Docker kapsayıcısıdır; Coolify dışında (Railway vb.) da aynı
ayarlarla çalışır.

---

## 3. Kullanıcı oluşturma

Şifreler düz metin olarak saklanmaz, yalnızca "özet"leri saklanır.
Özeti üretmek için:

**Kendi bilgisayarınızda** (Node.js 22 kurulu, bu depo indirilmiş olmalı):

```sh
read -rs SIFRE && printf '%s' "$SIFRE" | npm run -s hash-password; unset SIFRE
```

Komutu yazıp Enter'a basın, şifreyi yazın (ekranda görünmez), tekrar Enter.
Çıkan satır şuna benzer: `scrypt.n_5p4ZcjBn....xYz`

**Ya da Coolify'da**, kapı uygulamasının "Terminal" sekmesinde:

```sh
read -rs SIFRE && printf '%s' "$SIFRE" | node scripts/hash-password.js; unset SIFRE
```

Sonra `GATE_USERS` ayarına `kullaniciadi:özet` biçiminde yazın. Birden fazla
kullanıcı virgülle ayrılır:

```
GATE_USERS=osman:<özet>,ayse:<özet>
```

`<özet>` yerine yukarıdaki komutun çıktısını olduğu gibi yazın.
Kullanıcı adında yalnızca harf, rakam, nokta, alt çizgi ve tire kullanın.
Ayarı değiştirdikten sonra uygulamayı yeniden başlatın (Restart/Redeploy).

Aynı adresten 15 dakikada 5 hatalı deneme olursa giriş 15 dakika kilitlenir.

---

## 4. Canlıya çıkış

1. **Hemen açmak için:** kapı uygulamasında `GATE_ENABLED=false` yapıp yeniden
   başlatın. Kapı artık herkes için şeffaf geçittir; ziyaretçiler doğrudan
   yazılımı görür.
2. **Kalıcı olarak:** alan adını kapıdan silip tekrar arkadaki yazılıma yazın,
   sonra kapı uygulamasını silin. Projede hiçbir kalıntı kalmaz.
   (Form kayıtlarını saklamak isterseniz silmeden önce
   `/_gate/submissions.csv` dosyasını indirin.)

---

## 5. Birden fazla alan adı ve `COOKIE_DOMAIN`

Bir projenin birden fazla alan adı varsa (ör. arayüz ve panel ayrı), her alan
adını kapının "Domains" alanına ekleyin ve hangisinin nereye gideceğini
`GATE_ROUTES` ile yazın:

```
GATE_ROUTES=ornek.com=http://web:3000,panel.ornek.com=http://panel:8080
```

`GATE_ROUTES` verilince `UPSTREAM_URL` kullanılmaz. Listede olmayan bir alan
adı gelirse kapı her zaman bakım sayfasını gösterir.

Tek girişle bütün alt alan adlarında geçerli olmak için:

```
COOKIE_DOMAIN=.ornek.com
```

API alan adlarını (ör. `api.ornek.com`) kapının arkasına almanız genelde
gerekmez: API'nin kendi kimlik doğrulaması vardır ve tarayıcılar başka alan
adına giden API isteklerine giriş çerezini çoğu zaman eklemez.

---

## 6. İstisna adresleri (`BYPASS_PATHS`)

Bazı adreslerin dışarıdan girişsiz çağrılması gerekir: ödeme geri bildirimi,
webhook, mobil uygulama API'si gibi. Bunları virgülle yazın; sonda `*` "bu
ön ekle başlayan her şey" demektir:

```
BYPASS_PATHS=/api/webhooks/*,/odeme/geri-bildirim
```

Varsayılan olarak hiçbir istisna yoktur. Yalnızca gerçekten gereken adresleri ekleyin.

---

## 7. Cloudflare Turnstile (görünmez spam doğrulaması)

1. Cloudflare panelinde "Turnstile" → yeni site ekleyin, alan adınızı yazın.
2. Verilen iki anahtarı girin:
   `TURNSTILE_SITE_KEY` (site anahtarı) ve `TURNSTILE_SECRET_KEY` (gizli anahtar).

İkisi birlikte verilince doğrulama zorunlu olur (form JavaScript ister;
JavaScript'i kapalı ziyaretçiye e-posta adresi gösterilir). Verilmezse bu
katman atlanır; gizli tuzak alan, süre kontrolü ve saatte 3 gönderim sınırı
yine çalışır.

---

## 8. E-posta bildirimi (SMTP)

Her geçerli form gönderimi kaydedilir ve `NOTIFY_EMAIL` adresine bildirim
gider (varsayılan `info@lockdownsoft.tech`). Gönderim için:

```
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_USER=bildirim@lockdownsoft.tech
SMTP_PASS=...
SMTP_FROM=bildirim@lockdownsoft.tech
```

Port 465 ise şifreli bağlantı kendiliğinden açılır; 587 de kullanılabilir.
`SMTP_HOST` boşsa e-posta gönderilmez, kayıtlar yine `/_gate/submissions`
sayfasında görünür. E-posta gönderilemese de kayıt kaybolmaz.

Kayıtlar 12 ay sonra kendiliğinden silinir (`RETENTION_DAYS`).
`RETENTION_DAYS` değiştirilirse temaların hazır gizlilik metni hâlâ 12 ay
dediği için bu metni `TEXT_PRIVACY_NOTE_TR` ve `TEXT_PRIVACY_NOTE_EN` ile
yeni süreye göre değiştirin.

---

## 9. Ziyaret ölçümü (Umami)

Ölçüm tarayıcıya betik eklenerek değil, kapının sunucusundan Umami'ye bildirim
gönderilerek yapılır. Açmak için:

```
UMAMI_URL=https://umami.lockdownsoft.tech
UMAMI_WEBSITE_ID=Umami'de sitenin kimliği (Website ID)
```

Website ID, Umami'de siteyi ekledikten sonra sitenin ayarlarında görünür.

Gönderilen olaylar: bakım sayfası görüntüleme, `form_sent`, `spam_blocked`
(hangi katmanda), `login_ok`, `login_failed`, `login_locked`.
Form içeriği, e-posta adresi ve kullanıcı adı **gönderilmez**. Giriş yapmış
kişinin arkadaki yazılımdaki gezinmesi ölçülmez. Ekran boyutu gibi yalnızca
tarayıcının bildiği bilgiler Umami'de boş kalır.

Bildirimlerde sayfanın yalnızca yolu gider (ör. `/hakkimizda`); adresteki `?`
sonrası kısım ve gelinen sayfanın `?` sonrası kısmı gönderilmez, çünkü orada
e-posta adresi ya da şifre bağlantısı gibi bilgiler olabilir.

**Umami tarafındaki ayar (ülke ve tekil ziyaretçi için; doğrulanmadı, kendi
Umami'nizde kontrol edin):**
Kapı, ziyaretçinin IP adresini `X-Forwarded-For` başlığıyla gönderir. Umami'nin
bu başlığa bakması için **Umami servisinin** ortam ayarlarına şunu ekleyip
Umami'yi yeniden başlatmanız gerektiğini düşünüyoruz:

```
CLIENT_IP_HEADER=x-forwarded-for
```

Bu ayarın adı ve etkisi Umami belgelerinden doğrulanamadı; aşağıdaki nottaki
kontrolü mutlaka yapın. Ayar gerekiyorsa ve yapılmazsa Umami bütün ziyaretleri
kapının sunucusundan geliyormuş gibi sayabilir (tek ülke, az sayıda tekil
ziyaretçi).

**`UMAMI_URL` için mümkünse Umami'nin iç adresini kullanın.** `UMAMI_URL`
Umami'nin dışarıya açık adresi olursa (ör. `https://umami.lockdownsoft.tech`),
istek önce Umami'nin önündeki vekil sunucudan (Coolify'ın Traefik'i, varsa
Cloudflare) geçer. Bu vekil, kapının gönderdiği ziyaretçi IP'sini kendi
gördüğü adresle (kapının sunucusu) değiştirebilir ya da üzerine ekleyebilir.
Kapı ile Umami aynı sunucuda ve aynı Coolify ağındaysa Umami'nin iç adresini
yazın, ör. `UMAMI_URL=http://umami-konteyner-adi:3000`; istek o zaman araya
vekil girmeden doğrudan Umami'ye gider.

> **Önemli – ilk kurulumda kontrol edin.** Bu bildirimin biçimi ve
> `CLIENT_IP_HEADER` ayarı, kurulum sırasında Umami'nin resmi belgelerinden
> doğrulanamadı (belgelere erişilemedi). Bildirim biçimi Umami'nin resmi Node.js
> istemcisinin gönderdiği biçimle aynıdır. İlk yayından sonra şunu kontrol edin:
> farklı bir cihazdan (ör. cep telefonu, mobil veri) bakım sayfasını açın ve
> Umami'nin "Gerçek zamanlı" ekranında ziyaretin göründüğünü ve ülkenin doğru
> olduğunu (sunucunun ülkesi değil) doğrulayın. Ziyaret görünmüyorsa ya da ülke
> yanlışsa bölüm 13'teki "Umami'de hiçbir şey görünmüyor" maddesine bakın.

---

## 10. Gelen form gönderimleri

Giriş yaptıktan sonra `/_gate/submissions` adresinde gönderimler listelenir;
"CSV indir" bağlantısı hepsini Excel'de açılabilen bir dosya olarak verir.
"Posta" sütunu bildirim e-postasının durumunu gösterir: gönderildi, başarısız,
bekliyor ya da kapalı (SMTP ayarlı değil).

İlk gönderimlerden sonra "IP" sütununa bakın: farklı ziyaretçilerin gerçek
adresleri görünmelidir. Her satırda aynı adres varsa (çoğunlukla Coolify'ın ya
da Cloudflare'in iç adresi) `TRUST_PROXY_HOPS` yanlıştır ve bütün ziyaretçiler
aynı form ve giriş sınırını paylaşır. Önde yalnızca Coolify varsa `1`, önde
ayrıca Cloudflare (turuncu bulut) varsa `2` yapın ve yeniden başlatın. Bu
durumda uygulamanın günlüğünde bir kez `X-Forwarded-For has fewer entries than
TRUST_PROXY_HOPS` satırı da görünebilir.

---

## 11. Bütün ortam ayarları

| Ayar | Ne işe yarar | Örnek |
|---|---|---|
| `PORT` | Kapının dinlediği port. Coolify'da 3000 kalsın. | `3000` |
| `GATE_ENABLED` | `false` olursa kapı herkesi doğrudan yazılıma geçirir (canlıya çıkış). | `true` |
| `UPSTREAM_URL` | Arkadaki yazılımın iç adresi. Boşsa kapı yalnızca bakım sayfası + form olur. | `http://uygulama:8080` |
| `GATE_ROUTES` | Birden fazla alan adı için "alan adı=iç adres" listesi; `UPSTREAM_URL` yerine geçer. | `ornek.com=http://web:3000,panel.ornek.com=http://panel:8080` |
| `GATE_USERS` | Giriş yapabilecek kişiler: `kullanıcı:özet`, virgülle ayrılır (bölüm 3). | `osman:<özet>` |
| `SESSION_SECRET` | Oturum çerezini imzalayan gizli metin, en az 32 karakter. Örnek metinler ve tek karakter tekrarı kabul edilmez. Değiştirilirse herkesin oturumu kapanır. | `openssl rand -base64 48` çıktısı |
| `SESSION_DAYS` | Girişin kaç gün geçerli kalacağı. | `7` |
| `COOKIE_DOMAIN` | Tek girişin geçerli olacağı üst alan adı (bölüm 5). | `.ornek.com` |
| `INSECURE_COOKIES` | `true` yalnızca kendi bilgisayarında http ile denerken. Canlıda hep `false`. | `false` |
| `TRUST_PROXY_HOPS` | Önde kaç vekil sunucu var. Coolify tek başına: `1`. Önde ayrıca Cloudflare (turuncu bulut) varsa: `2`. | `1` |
| `BYPASS_PATHS` | Girişsiz geçecek adresler, virgülle; sonda `*` olabilir (bölüm 6). | `/api/webhooks/*` |
| `MAINTENANCE_STATUS` | Bakım sayfasının yanıt kodu. Yalnızca `200` ya da `500`–`599` arası kabul edilir; başka bir değerde servis başlamaz. Boşsa: yazılım varsa 503, yoksa 200. | `503` |
| `RETRY_AFTER` | 503 yanıtında arama motorlarına "şu kadar saniye sonra tekrar gel". | `3600` |
| `THEME_DIR` | Tema klasörü. Model dallarında değiştirmeye gerek yok. | `./theme` |
| `DATA_DIR` | Form kayıtlarının durduğu klasör. Docker'da `/data` (değiştirmeyin). | `/data` |
| `PROJECT_NAME` | Sayfada ve bildirim e-postasında görünen proje adı. | `Abro Filyos` |
| `CONTACT_EMAIL` | Sayfada gösterilen iletişim e-postası. | `info@lockdownsoft.tech` |
| `LOCATIONS` | Sayfadaki konumlar, `\|` ile ayrılır. | `İstanbul, Türkiye\|Welwyn Garden City, UK` |
| `ACCENT_COLOR` | Vurgu rengi (`#` ile başlayan renk kodu). | `#e4572e` |
| `DEFAULT_SCHEME` | Açılış görünümü: `auto` (ziyaretçinin tercihi), `dark` ya da `light`. | `auto` |
| `LAUNCH_DATE` | Geri sayım modelinde açılış tarihi ve saati. Yerel saati, sonuna saat farkıyla birlikte yazın; Türkiye için fark `+03:00`'tür (saniye isteğe bağlı). Yalnızca tarih (`2027-03-01`) ya da farksız saat (`2027-03-01T09:00`) kabul edilmez; servis başlamaz. | `2027-03-01T09:00:00+03:00` |
| `TEXT_<ANAHTAR>_TR` / `TEXT_<ANAHTAR>_EN` | Temadaki herhangi bir metni değiştirir. Anahtarlar temanın `texts.json` dosyasındadır. Boş bırakılan değer yok sayılır, temanın kendi metni kullanılır. | `TEXT_TITLE_TR=Çok yakında` |
| `RETENTION_DAYS` | Form kayıtlarının kaç gün sonra silineceği. | `365` |
| `NOTIFY_EMAIL` | Form bildirimlerinin gideceği adres. | `info@lockdownsoft.tech` |
| `SMTP_HOST` | E-posta sunucusu. Boşsa bildirim e-postası gönderilmez. | `smtp.hostinger.com` |
| `SMTP_PORT` | E-posta sunucusunun portu. | `465` |
| `SMTP_USER` | E-posta kullanıcı adı. | `bildirim@lockdownsoft.tech` |
| `SMTP_PASS` | E-posta şifresi. | `...` |
| `SMTP_FROM` | Bildirimin gönderen adresi. Boşsa `SMTP_USER` kullanılır. | `bildirim@lockdownsoft.tech` |
| `TURNSTILE_SITE_KEY` | Cloudflare Turnstile site anahtarı (bölüm 7). | `0x4AAAA...` |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile gizli anahtarı. | `0x4AAAA...` |
| `UMAMI_URL` | Umami'nin adresi (bölüm 9). | `https://umami.lockdownsoft.tech` |
| `UMAMI_WEBSITE_ID` | Umami'de sitenin kimliği. | `3f0c...-...` |

Bütün ayarların listesi `.env.example` dosyasındadır. Oradaki gizli bilgi
alanları (`GATE_USERS`, `SESSION_SECRET`, e-posta şifresi, Turnstile ve Umami
anahtarları) bilerek boştur; gerçek değerleri siz girersiniz.
Ayarlarda yanlışlık varsa (ör. kısa `SESSION_SECRET`, bozuk `GATE_USERS`)
servis hiç başlamaz ve günlükte hangi ayarın hatalı olduğunu yazar; böylece kapı
yanlışlıkla açık kalmaz.

---

## 12. Çekirdekteki düzeltmeleri model dallarına aktarma

Kapının kendisinde (çekirdek, `main` dalı) bir düzeltme yapıldığında her model
dalına aktarılması gerekir:

```sh
git checkout model/klasik
git merge main
git push

git checkout model/geri-sayim
git merge main
git push
```

Sonra Coolify'da ilgili uygulamaları yeniden yayınlayın (otomatik yayın
açıksa kendiliğinden olur). Model dallarında yalnızca `theme/` klasörü
değiştirilmelidir; böylece birleştirmede çakışma çıkmaz.

---

## 13. Sorun giderme

**Servis başlamıyor, günlükte "Tema klasörü bulunamadı" yazıyor.**
Coolify'da `main` dalı seçilmiş. Çekirdek dalda tema yoktur. Uygulamanın
ayarlarında dalı `model/klasik` ya da `model/geri-sayim` yapıp yeniden yayınlayın.

**Servis başlamıyor, günlükte "Invalid configuration" yazıyor.**
Satırda adı geçen ayarı düzeltin. En sık sebepler: `SESSION_SECRET` 32
karakterden kısa ya da örnek/çok basit bir metin ("is a placeholder or too
simple"; `openssl rand -base64 48` ile yenisini üretin), `GATE_USERS` biçimi
bozuk, `UPSTREAM_URL` verilmiş ama `GATE_USERS` ya da `SESSION_SECRET` boş
(`.env.example` olduğu gibi kopyalandıysa bu ikisi boştur).

**Şifremi unuttum.**
Bölüm 3'teki komutla yeni bir özet üretin, `GATE_USERS` içindeki eski özetin
yerine yazın ve uygulamayı yeniden başlatın. Eski şifre artık çalışmaz. O ana
kadar açık olan oturumları da kapatmak isterseniz `SESSION_SECRET` değerini de
değiştirin.

**Giriş "kilitlendi" diyor.**
Aynı adresten 15 dakikada 5 hatalı deneme yapılmış. 15 dakika bekleyin ya da
uygulamayı yeniden başlatın (kilit bellekte tutulur).

**Form e-postaları gelmiyor.**
1. `/_gate/submissions` sayfasına bakın. Gönderim orada yoksa form hiç
   kaydedilmemiştir (spam koruması engellemiş olabilir).
2. "Posta" sütunu "kapalı" ise `SMTP_HOST` ayarlı değildir.
3. "başarısız" ise uygulamanın günlüğünde `gate: mail for submission ... failed`
   satırını arayın; yanında hata kodu yazar. Kullanıcı adı/şifre, port (465 ya
   da 587) ve `SMTP_FROM` adresinin o e-posta hesabına ait olduğunu kontrol edin.
4. "gönderildi" ise e-posta yola çıkmıştır; alıcının spam klasörüne bakın.

**Umami'de hiçbir şey görünmüyor.**
1. `UMAMI_URL` ve `UMAMI_WEBSITE_ID` ikisi de dolu mu? Biri boşsa hiçbir şey gönderilmez.
2. Uygulamanın günlüğünde `gate: umami event failed` satırı var mı? Varsa
   yanındaki neden (ör. bağlanamadı, `HTTP 400`) sorunu gösterir. Kapının
   sunucusundan Umami adresine ulaşılabildiğini kontrol edin.
3. Yalnızca bakım sayfasının tarayıcıda açılması sayılır; giriş yapmış
   kişilerin gezinmesi, `curl` gibi araçlar ve tarayıcı bilgisi göndermeyen
   istekler sayılmaz. Denemeyi giriş yapmamış bir tarayıcıyla (gizli pencere) yapın.
4. Ziyaretler görünüyor ama ülke hep aynıysa (çoğunlukla sunucunun ülkesi):
   büyük olasılıkla Umami ziyaretçinin IP'sini görmüyor. Umami servisinde
   `CLIENT_IP_HEADER=x-forwarded-for` ayarlı mı bakın ve `UMAMI_URL` olarak
   Umami'nin dışarıya açık adresi yerine iç adresini deneyin (bölüm 9). Bu
   ayarın Umami'deki etkisi doğrulanmadı; kendi Umami'nizde deneyerek kontrol edin.
5. Hâlâ görünmüyorsa Umami sürümünüzün belgelerinde `/api/send` adresinin ve
   `CLIENT_IP_HEADER` ayarının bu kılavuzdaki gibi olduğunu kontrol edin
   (bölüm 9'daki nota bakın).

**Giriş yaptıktan sonra "502 Bad Gateway" görünüyor.**
Kapı arkadaki yazılıma ulaşamıyor. `UPSTREAM_URL` içindeki iç adı ve portu,
ve yazılımın çalıştığını kontrol edin.
