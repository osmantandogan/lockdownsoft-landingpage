# Bakım Kapısı — Tasarım

Tarih: 2026-12-12

## Amaç ve neden

Lockdownsoft'un projeleri (Abro Filyos, Fişkasa, H-OS ve sonrakiler) geliştirme
sürerken alan adlarında "yapım aşamasında" sayfası göstermeli; ekip ise aynı
adresten giriş bilgisiyle arkadaki yazılıma ulaşabilmeli. Proje hazır olduğunda
kapı tek hamleyle kalkmalı ve site canlıya çıkmalı. Aynı çözüm her projede,
projenin koduna dokunmadan kullanılabilmeli.

Bu depo bugün tek bir statik `index.html` (bakım sayfası) ve `logo-1.png`
içeriyor. Depo, bu sayfayı sunan ve arkasındaki yazılımı koruyan küçük bir
servise ("kapı") dönüşecek.

## Hedefler

- Ziyaretçi her adreste bakım sayfasını görür; arkadaki yazılımdan hiçbir şey sızmaz.
- Giriş yapan kişi aynı adreste arkadaki yazılımı normal şekilde kullanır.
- Kapı, arkadaki yazılımın dilinden ve yapısından bağımsızdır.
- Birden fazla tasarım modeli vardır; her model ayrı bir daldadır ve Coolify'da
  yayınlanacak dal seçilerek kullanılır.
- Canlıya çıkış tek ayardır.
- Bakım sayfasında spam korumalı bir iletişim formu vardır.
- Umami ile ziyaret ölçümü isteğe bağlı açılır.

## Hedef olmayanlar

- Gerçek bir tanıtım (landing) sitesi.
- Müşteri hesapları, kayıt olma, şifre sıfırlama, kullanıcı yönetim ekranı.
- Bütün projelerin formlarını tek yerde toplayan merkezi panel.
- Arkadaki yazılımın kendi giriş sisteminin yerine geçmek; kapı yalnızca ön perdedir.

## Başarısızlık sayılacak durumlar

- Giriş yapmamış birinin herhangi bir yolla (alt adres, API, websocket)
  arkadaki yazılıma ulaşabilmesi.
- Kapının, giriş yapmış kullanıcı için arkadaki yazılımı bozması (oturum
  çerezleri, dosya yükleme, websocket, yönlendirmeler).
- Formun spam ile dolması ya da gerçek bir talebin sessizce kaybolması.
- Kapı kaldırılırken projede kalıntı bırakması.

## Yaklaşımlar

1. **Kapı, projenin önünde duran ayrı bir servis (seçilen).** Alan adı kapıya
   bağlanır; kapı girişi olmayana bakım sayfasını gösterir, girişi olanın
   isteklerini arkadaki yazılıma aktarır. Her yazılımla çalışır, proje koduna
   dokunmaz, kaldırması tek ayardır. Bedeli: her proje için bir küçük servis
   daha çalışır.
2. **Kapı kodunun her projenin içine aktarılması.** Her yazılım türü için ayrı
   sürüm gerekir, proje koduna karışır, kaldırırken kalıntı riski vardır.
   Reddedildi.
3. **Yalnızca tarayıcıda çalışan şifreli sayfa.** Gerçek koruma sağlamaz.
   Reddedildi.

Osman birinci yolu seçti.

## Nasıl davranır

### Ziyaretçi (giriş yok)

- Hangi adresi isterse istesin bakım sayfası döner. Yanıt kodu 503'tür ve
  `Retry-After` başlığı taşır; böylece arama motorları sayfayı kalıcı içerik
  saymaz.
- Sayfada: logo, durum etiketi, başlık, kısa açıklama, iletişim formu, e-posta
  bağlantısı, konumlar, küçük bir "Giriş" bağlantısı.
- Metinler Türkçe ve İngilizce bulunur; tarayıcı diline göre seçilir, sayfada
  dil değiştirme düğmesi vardır.

### Giriş

- "Giriş" bağlantısı kullanıcı adı ve şifre isteyen sade bir ekran açar.
- Doğru bilgiyle imzalı, yalnızca sunucunun okuyabildiği bir oturum çerezi
  verilir (7 gün). Sonraki bütün istekler arkadaki yazılıma aktarılır;
  websocket dahil.
- Aynı adresten 15 dakikada 5 hatalı deneme sonrası giriş geçici olarak kilitlenir.
- Kullanıcılar ortam ayarında tutulur (kullanıcı adı + şifre özeti). Birden
  fazla kullanıcı tanımlanabilir. Şifreler düz metin saklanmaz; özet üretmek
  için depoda küçük bir komut bulunur.
- Çıkış için sabit bir adres vardır.
- Kapının kendi adresleri tek bir ayrılmış ön ek altında toplanır (`/_gate/`),
  arkadaki yazılımın adresleriyle çakışmaz.

### Ziyaretçinin adresi

Giriş kilidi ve gönderim sınırı ziyaretçinin IP adresine göre işler. Kapı,
önündeki tek bir vekil sunucunun (Coolify'ın kendi vekili) bildirdiği adrese
güvenir; önde Cloudflare gibi ikinci bir katman varsa güvenilen katman sayısı
ortam ayarından artırılır. Varsayılan dışındaki başlıklara güvenilmez.
(Karar: Claude.)

### Birden fazla alan adı

Bir projenin birden fazla alan adı olabilir (Abro Filyos'ta arayüz ve API ayrı
alan adlarında). Kapı, "alan adı → iç adres" eşlemesi alır; tek eşleme en
yaygın durumdur. Oturum çerezinin geçerli olacağı üst alan adı ortam ayarından
verilebilir, böylece tek giriş bütün alt alan adlarında geçer. API alan adları
varsayılan olarak kapının arkasına alınmaz: tarayıcılar başka alan adına giden
API çağrılarına çerezi çoğu kurulumda eklemez ve API'nin zaten kendi kimlik
doğrulaması vardır. İstenirse eşlemeye eklenir. (Karar: Claude.)

### İstisna adresleri

Arkadaki yazılımın dışarıdan çağrılması gereken adresleri (ödeme geri
bildirimi, webhook, mobil uygulama API'si) olabilir. Ortam ayarıyla verilen
adres kalıpları kapıdan girişsiz geçer. Varsayılan olarak hiçbir istisna yoktur.

### Canlıya çıkış

- `GATE_ENABLED=false` yapılınca kapı herkes için şeffaf geçişe döner.
- Kalıcı çözüm olarak kapı servisi silinir ve alan adı doğrudan yazılıma
  bağlanır. Projede kalıntı kalmaz.

### Arkada yazılım yoksa

Arkadaki yazılımın adresi verilmezse kapı yalnızca bakım sayfası ve form
olarak çalışır. `lockdownsoft.tech` ilk kullanım böyle olacak. Bu kipte:

- "Giriş" bağlantısı sayfada gizlenir, ama kullanıcı tanımlıysa giriş adresi
  doğrudan yazılarak açılır ve giriş yapan kişi gönderim listesine gider.
- Kullanıcı ve oturum anahtarı zorunlu değildir; tanımlı değilse gönderimler
  yalnızca e-postayla ulaşır.
- Sayfa 503 yerine 200 koduyla döner ki şirketin ana alan adı arama
  sonuçlarından düşmesin. Yanıt kodu her kipte ortam ayarından değiştirilebilir.

(Karar: Claude.)

### İletişim formu

- Alanlar: ad, e-posta, mesaj.
- Spam koruması, hepsi sunucuda doğrulanır:
  1. Cloudflare Turnstile (görünmez doğrulama). Anahtarlar verilmişse
     doğrulama zorunludur: doğrulaması olmayan gönderim reddedilir, yani form
     JavaScript ister. Anahtarlar verilmemişse bu katman atlanır, diğerleri
     çalışır. (Karar: Claude.)
  2. Gizli tuzak alan: doluysa gönderim sessizce yutulur.
  3. Süre kontrolü: sayfa açıldıktan sonra 3 saniyeden kısa sürede gelen
     gönderim reddedilir. Süre damgası imzalıdır, elle değiştirilemez.
  4. Gönderim sınırı: aynı adresten saatte 3.
- Geçen gönderim proje adıyla birlikte kalıcı olarak kaydedilir ve bildirim
  e-postası gider (varsayılan alıcı `info@lockdownsoft.tech`). E-posta
  gönderilemese bile kayıt durur ve hata günlüğe yazılır.
- Giriş yapmış kullanıcı, kapının kendi adresinde gelen gönderimleri liste
  olarak görebilir ve CSV indirebilir.
- Ziyaretçiye başarı ve hata durumları sayfa yenilenmeden gösterilir.
  Turnstile kapalıyken form JavaScript olmadan da çalışır; Turnstile açıkken
  JavaScript'i kapalı ziyaretçiye e-posta adresi gösterilir.
- Formun altında iki dilde kısa bir aydınlatma notu bulunur (verinin yalnızca
  talebe dönüş için kullanıldığı). Onay kutusu yoktur. Kayıtlar 12 ay sonra
  kendiliğinden silinir; süre ortam ayarından değişir. (Karar: Claude; hukuki
  metni Osman gözden geçirmeli.)

### Ölçüm (Umami)

Umami sunucuda zaten kurulu ve çalışıyor (İş Araçları projesi). Ölçüm
tarayıcıya betik eklenerek değil, kapının sunucu tarafından Umami'nin olay
adresine bildirim göndermesiyle yapılır (Osman'ın önerisi). Ortam ayarında
Umami adresi ve site kimliği verilirse açılır; verilmezse hiçbir şey gönderilmez.

- Gönderilen olaylar: bakım sayfası görüntüleme, form gönderildi, spam
  engellendi (hangi katmanda), giriş başarılı, giriş hatalı, giriş kilitlendi.
- Ziyaretçinin tarayıcı bilgisi, dili, geldiği sayfa ve IP adresi bildirime
  eklenir ki Umami tekil ziyaretçi ve ülke ayrımını yapabilsin. Bunun için
  Umami tarafında iletilen IP başlığına güvenme ayarı gerekir; kurulum
  kılavuzunda anlatılır.
- Bildirimler ziyaretçiyi bekletmez: arka planda gönderilir, Umami'ye
  ulaşılamazsa istek yine normal yanıtlanır ve hata günlüğe yazılır.
- Giriş yapmış kullanıcının arkadaki yazılımdaki gezinmesi ölçülmez.
- Form içeriği, e-posta adresi ya da kullanıcı adı Umami'ye gönderilmez.
- Bilinen sınır: ekran boyutu gibi yalnızca tarayıcının bildiği ayrıntılar
  Umami'de boş kalır.

## Tasarım modelleri ve dallar

- Servisin çekirdeği (kapı, giriş, form, aktarma) bütün modellerde aynıdır.
  Bir model yalnızca görünümdür: tek bir tema klasörü (sayfa şablonu, stil,
  betik, görseller).
- Çekirdek ana dalda yaşar. Her model `model/<ad>` dalındadır ve ana dal +
  kendi tema klasöründen oluşur. Çekirdekteki düzeltmeler ana daldan model
  dallarına birleştirilir.
- İlk iki model (Osman'ın kararı: koyu ve açık ayrı model değil, tek modelin
  iki görünümü):
  1. **klasik** (`model/klasik`) — bugünkü sayfanın elden geçirilmiş hali:
     hareketli geometrik arka plan, serif başlık. Aynı yerleşimin koyu ve açık
     görünümü vardır; ziyaretçinin sistem tercihine göre açılır, sayfada
     değiştirme düğmesi bulunur. Varsayılan görünüm ortam ayarından
     sabitlenebilir. (Düğme ve sabitleme: Claude'un kararı.)
  2. **geri-sayim** (`model/geri-sayim`) — açılış tarihine geri sayım yapan,
     yerleşimi klasikten farklı model; tarih ortam ayarından gelir. O da koyu
     ve açık görünümü destekler. Tarih geçmişse sayaç yerine "çok yakında"
     gösterilir. (Son iki cümle: Claude'un kararı.)
- Proje adı, logo, başlık, açıklama, iletişim e-postası, konumlar ve vurgu
  rengi ortam ayarından değişir; proje başına dal çoğaltmak gerekmez.
- Bütün modeller mobil uyumlu, klavyeyle kullanılabilir ve "hareketi azalt"
  tercihine saygılıdır.

## Coolify'da kullanım

Her proje için: bu depodan yeni bir uygulama oluşturulur, istenen model dalı
seçilir, ortam ayarları girilir (arkadaki yazılımın iç adresi, kullanıcılar,
oturum anahtarı, proje adı ve isteğe bağlı olanlar), projenin alan adı kapıya
taşınır, arkadaki yazılımın dışarıya açık alan adı kaldırılır ki kapı
dolanılamasın. Depoda bu adımları anlatan bir kurulum kılavuzu ve örnek ortam
dosyası bulunur.

## Kısıtlar

- Tek kapsayıcı, Dockerfile ile yayınlanır; Coolify dışında da (Railway vb.) çalışır.
- Kalıcı veri (form kayıtları) tek bir bağlı dizinde durur.
- Gizli bilgiler (şifre özetleri, oturum anahtarı, e-posta şifresi, Turnstile
  anahtarı) yalnızca ortam ayarındadır; depoya girmez.
- Arkada yazılım tanımlıyken oturum anahtarı ya da kullanıcı tanımı eksikse
  kapı açık kalmaz: servis başlamaz ya da herkese bakım sayfası gösterir.

## Yapana bırakılanlar

- Dil ve kitaplıklar (beklenti: Node.js, az bağımlılık), veri saklama biçimi
  (beklenti: SQLite), e-posta gönderim yolu (beklenti: SMTP).
- Ortam ayarlarının kesin adları, `GATE_ENABLED` dışında.
- Tema klasörünün iç yapısı ve şablon yöntemi.
- Sınırların bellekte mi kalıcı mı tutulacağı.
- Otomatik testlerin kapsamı; en azından: girişsiz erişimin her yolda
  engellenmesi, giriş sonrası aktarma (websocket dahil), dört spam katmanı,
  hatalı giriş kilidi, `GATE_ENABLED=false` geçişi.
