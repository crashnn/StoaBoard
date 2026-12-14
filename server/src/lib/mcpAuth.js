// MCP ucunun kimlik kapısı.
//
// Oturum çerezi taşımayan tek korumalı yüzey burasıdır: istek bir tarayıcıdan
// değil, kullanıcının Claude istemcisinden geliyor ve çerez taşıyamıyor.
// Bu yüzden `requireAuth` yerine bearer anahtar kullanılıyor.
//
// Bu, "uç açık" demek DEĞİL — farklı korunuyor demek. Ayrım önemli: uç
// `yetki.test.js`teki ACIK_UCLAR muafiyet listesine yazılmadı, testin kendisi
// `requireMcpToken`ı denk koruma sayacak biçimde genişletildi ve her MCP
// ucunda onu şart koşuyor. Muafiyet bayatlar, kapı bayatlamaz (CLAUDE.md,
// "kuralı belgeye değil, doğrulayana yaz").

import { prisma } from '../db.js';
import { config } from '../config.js';
import { lookupSlug } from './mcpToken.js';
import { anahtarSahibiniBul } from './mcpTokenStore.js';
import { recordAudit, AUDIT } from './audit.js';

/**
 * Anahtarı istekten çıkarır. İki başlık kabul edilir.
 *
 * `Authorization: Bearer <anahtar>` asıl biçim ve komut satırı istemcileri
 * (`claude mcp add --header`) bunu kullanıyor.
 *
 * `X-Auth-Token: <anahtar>` ise Claude'un tarayıcı içindeki bağlayıcı ekranı
 * için var (10 Eylül 2026). O ekran asıl kimliği OAuth ile kuruyor ve ek
 * başlıklar için kapalı bir ad listesi sunuyor — `Authorization` o listede
 * yok, `x-auth-token` var. StoaBoard'da OAuth yetkilendirme sunucusu
 * bulunmadığı için bağlayıcı "couldn't register" ile düşüyordu; ikinci başlık
 * o ekranı OAuth yazmadan çalışır hâle getiriyor.
 *
 * Güvenlik açısından bir gevşeme değil: taşınan sır aynı sır, yalnızca
 * geldiği başlık farklı. Doğrulama tek yerde (`lookupSlug`, özet
 * karşılaştırması) ve iki yol da oradan geçiyor. "Anahtar yoksa geç" hâli
 * hiçbir dalda yok.
 *
 * `Bearer ` öneki X-Auth-Token'da da hoş görülüyor: kullanıcı alışkanlıkla
 * yazarsa sessizce başarısız olmasın — sessiz başarısızlık bu deponun
 * tekrar eden kusuru.
 */
function bearerToken(req) {
  const auth = (req.get?.('authorization') || '').trim();
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  if (m) return m[1];

  const alt = (req.get?.('x-auth-token') || '').trim();
  if (!alt) return yolAnahtari(req);
  const am = /^(?:Bearer\s+)?(\S+)$/i.exec(alt);
  if (!am) return null;
  // Yalnızca "Bearer" yazılmışsa ardında anahtar yok demektir; desen onu
  // anahtar sanıyordu. Testte yakalandı (guvenlik.test.js).
  return /^Bearer$/i.test(am[1]) ? null : am[1];
}

/**
 * Adrese gömülü anahtar: `/mcp/k/<anahtar>` (14 Aralık 2026).
 *
 * ChatGPT'nin özel MCP bağlayıcı ekranı yalnızca "OAuth" ya da "kimlik
 * doğrulama yok" sunuyor; başlık eklenecek bir alan yok. StoaBoard'da OAuth
 * sunucusu olmadığı için anahtarı taşıyabilecek tek yer adresin kendisi.
 *
 * Bedeli bilinçli: adres, başlığın aksine vekil kayıtlarına ve istemcinin
 * ayarlarına yazılır. Bu yüzden bu yol yalnızca ayrı, kolay iptal edilen bir
 * anahtarla kullanılmalı (Ayarlar → Claude bağlantısı). Doğrulama başlık
 * yollarıyla aynı yerden geçiyor (`lookupSlug` / `anahtarSahibiniBul`);
 * yalnızca anahtarın kaynağı farklı.
 *
 * Başlıklar önce gelir: başlık da varsa o kazanır. Değer `app.js`teki
 * `/mcp/k/:anahtar` bağlamasının koyduğu tek yol parçasıdır ve anahtar
 * alfabesinin dışına taşarsa null — yokluk hâli burada da geçiş değil.
 */
function yolAnahtari(req) {
  const ham = req.mcpYolAnahtari;
  if (typeof ham !== 'string') return null;
  return /^[A-Za-z0-9_-]{8,200}$/.test(ham) ? ham : null;
}

// Saf mantık; testten çağrılabilsin diye dışa açık. Kapının kendisi
// `requireMcpToken`, bu yalnızca başlık ayrıştırma.
export { bearerToken as _bearerToken };

/**
 * MCP anahtarını doğrular ve isteği kullanıcıya bağlar.
 *
 * Başarıda `req.mcpUser` dolar. Başarısızlıkta 401 — hiçbir koşulda "anahtar
 * yoksa geç" yok.
 *
 * Anahtarın yokluğu ile yanlışlığı aynı kodu döndürüyor: ayırmak, geçerli
 * anahtar biçimini deneyerek arayan birine geri bildirim vermek olurdu.
 * "Anahtar geçerli ama kullanıcı yok" ise ayrı kod taşıyor; oraya ulaşmak
 * zaten geçerli bir anahtar gerektiriyor ve bu bir yapılandırma hatasıdır —
 * ayırt edilebilmesi gerekiyor.
 */
export async function requireMcpToken(req, res, next) {
  try {
    const token = bearerToken(req);
    const slug = lookupSlug(config.mcp.tokens, token);

    // Ortam değişkeninde yoksa kişinin kendi ürettiği anahtarlara bakılıyor
    // (Ayarlar → Claude bağlantısı, `mcp_tokens`). Sıra bilinçli: ortam
    // değişkeni ilk kurulum ve acil durum yolu, veritabanına ulaşılamasa da
    // çalışmalı.
    if (!slug) {
      const kayit = token ? await anahtarSahibiniBul(token) : null;
      if (kayit?.user) {
        req.mcpUser = kayit.user;
        req.mcpTokenId = kayit.tokenId;
        return next();
      }
      // İptal edilmiş anahtar, olmayanla aynı 401'i alıyor; ayrım yalnızca
      // denetim kaydında — sahibinin "iptal ettiğim anahtar hâlâ deneniyor mu"
      // sorusu için.
      let reason = 'anahtar sunulmadı';
      if (token) reason = kayit?.iptal ? 'iptal edilmiş anahtar' : 'bilinmeyen anahtar';
      recordAudit(req, {
        action: AUDIT.MCP_AUTH_FAILED,
        // Yalnızca iptal edilmiş anahtarda dolu: deneme sahibinin kaydına düşsün.
        user: kayit?.sahip || null,
        detail: { reason, ...(kayit?.tokenId ? { token_id: String(kayit.tokenId) } : {}) },
      });
      return res.status(401).json({
        error: 'err_mcp_token_invalid',
        message: 'MCP anahtarı geçersiz',
      });
    }

    const user = await prisma.user.findUnique({ where: { slug } });
    if (!user) {
      // Anahtar geçerli ama işaret ettiği kullanıcı silinmiş. Kapalı
      // başarısızlık: "kullanıcıyı yeniden oluştur" ya da "sahipsiz çalıştır"
      // gibi bir kurtarma yolu bilinçli olarak yok.
      recordAudit(req, {
        action: AUDIT.MCP_AUTH_FAILED,
        detail: { reason: 'anahtarın kullanıcısı bulunamadı', slug },
      });
      return res.status(401).json({
        error: 'err_mcp_user_unknown',
        message: 'MCP anahtarının kullanıcısı bulunamadı',
      });
    }

    req.mcpUser = user;
    return next();
  } catch (err) {
    return next(err);
  }
}
