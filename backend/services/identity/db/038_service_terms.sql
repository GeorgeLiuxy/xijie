-- Released documents remain addressable by the digest of their UTF-8, LF-normalized text.
CREATE TABLE service_terms_documents (
  sha256 text PRIMARY KEY CHECK (sha256 = encode(sha256(convert_to(body, 'UTF8')), 'hex')),
  edition integer NOT NULL CHECK (edition > 0),
  version text NOT NULL CHECK (length(version) BETWEEN 1 AND 40),
  locale text NOT NULL CHECK (locale IN ('zh-CN','en')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 500000 AND position(chr(13) IN body)=0),
  UNIQUE (locale, edition), UNIQUE (locale, version)
);
INSERT INTO service_terms_documents(sha256, edition, version, locale, body)
SELECT encode(sha256(convert_to(body, 'UTF8')), 'hex'), 1, '1.0', locale, body
FROM (
SELECT locale, replace(replace(source, E'\r\n', E'\n'), E'\r', E'\n') AS body
FROM (VALUES
  ('zh-CN', $terms$西界服务条款
版本 1.0 · 2026 年 11 月 24 日

1. 你可以怎样使用西界
本条款适用于你与西界服务运营者之间关于使用西界的约定。你可以记录人物故事、整理回忆，并在相关功能开放时与 AI 呈现的人物互动。登录前可阅读本条款、《隐私政策》和《AI 呈现说明》，自行决定是否开设或使用账号。提供本机体验的版本也允许你先在设备上写回忆。未成年人使用依法需要监护人同意的功能时，请先与监护人共同阅读相关说明并取得同意。

2. 你的作品和他人的权利
你对原创文字、照片和录音享有的权利仍归你。你允许我们在你选择的功能所必需的范围内保存、展示或传递你提交的材料。例如，你为一位人物添加照片时，允许我们在你的账号内展示这张人物照片。使用他人的照片、声音、私密经历或作品前，请确认你有相应权利，并在需要时取得本人或其他权利人的许可。记录已故亲友时，也请尊重其生前意愿和其他家人的隐私。请勿利用西界冒充他人、骚扰他人，或公开他人的私密信息。

3. 人物原文与 AI 回应
你写下的故事是你提供的原文。人物对话、回响或其他标注为 AI 的内容由模型生成，可能与真实经历不同。请勿将它们作为当事人说过的话、作出的承诺或授权向他人出示。你可以自行决定是否使用 AI 功能；涉及私人文字、照片或声音的具体处理，以相应功能的说明及你作出的授权为准。

4. 账号、本机草稿与分享
请保管好账号的登录凭据和短信验证码。在共用设备上，本机游客资料可能被其他使用者看到。登录后的动态草稿由你选择是否保存到当前浏览器；清除浏览数据、结束无痕会话、退出或切换账号可能移除本机副本。需要长期保留的原件，请另存一份。分享邀请或相册前请核对接收对象，收到链接的人可能再次转发。

5. 邮资、订单与付款
如当前版本提供付费项目，请在确认前查看商品所含邮资、订单金额、币种和支付方式。付款结果暂未确认时，请先查看订单记录，再决定是否重试。付款确认、邮资到账和退款进度分别以该笔订单的最新记录为准。你依法享有的退款、投诉及其他消费者权利不受本条款限制。

6. 授权、资料和退出
登录勾选本条款与允许处理私人材料是不同的操作。使用账号服务时，你可以在「我 → 隐私与 AI 说明」查看和管理相关授权，并在提供导出功能时下载自己的资料。要注销账号，请前往「我 → 账号管理 → 注销账号」，先阅读页面说明，按需要导出资料，再确认申请。仅退出登录不会提交注销申请。

7. 内容问题和争议
发现侵权、冒充或不适当内容时，可从提供举报入口的内容提交说明，在「我 → 隐私与 AI 说明 → 举报记录与处理进度」查看处理情况。使用付费服务发生争议时，请保留订单编号与付款凭证。你可以向有权处理该事项的机构投诉，或依法寻求其他救济。本条款不排除任何一方依法应承担的责任。
$terms$),
  ('en', $terms$Elysium (Xijie) Terms of Service
Version 1.0 · November 24, 2026

1. Using Elysium
These terms govern your use of Elysium and your relationship with the operator providing the service. You can record stories about people, collect memories and, where available, interact with AI portrayals. Before deciding whether to create or use an account, you can read these terms, the Privacy Policy and the AI Presence Notice. Versions that offer a local guest experience also let you write a memory on your device. If you are a minor and a feature requires a guardian’s consent by law, review the information together and obtain that consent before using the feature.

2. Your work and the rights of others
You retain your rights in the original text, photos and recordings you create. You allow us to store, display or transmit the material you submit to the extent needed for the features you choose. For example, adding a photo to a person’s profile allows us to display it in that profile within your account. Before using someone else’s image, voice, private experiences or work, make sure you have the necessary rights and obtain permission from the person or other rights holder where required. When writing about someone who has died, respect the wishes they expressed during their lifetime and the privacy of other family members. Do not use Elysium to impersonate or harass anyone, or to expose someone’s private information.

3. Original stories and AI responses
The original story is the text you provided. Character replies, echoes and other content marked as AI-generated are produced by a model and may differ from actual events. Do not present them to others as the person’s own words, promises or authorization. You decide whether to use AI features. The information shown for each feature and the permissions you give govern how it may process private text, photos or voice recordings.

4. Accounts, device drafts and sharing
Protect your sign-in credentials and SMS verification codes. On a shared device, other users may see material you save as a guest. When signed in, you choose whether to save a post draft in the current browser. Clearing browsing data, ending private browsing, signing out or switching accounts can remove the device copy. Keep a separate copy of originals you want to keep long term. Check the intended audience before sharing an invitation or album. Recipients may forward the link.

5. Postage, orders and payments
Where paid items are available, check the postage units included, total price, currency and payment method before confirming. If a payment is unconfirmed, look up the order before deciding whether to try again. The order’s latest record shows the payment status, delivery of postage units and refund progress separately. These terms preserve your statutory rights to refunds, complaints and other consumer remedies.

6. Permissions, your data and leaving
Agreeing to these terms at sign-in is separate from granting permission to process private material. When using account services, you can review your permissions under Me → Privacy & AI and download your data where export is available. To request account deletion, open Me → Manage account → Delete account. Read the information shown there and export anything you need before confirming. Signing out does not submit a deletion request.

7. Content concerns and disputes
If you encounter infringement, impersonation or inappropriate content, you can submit a report from content that offers a reporting option. Check its progress under Me → Privacy & AI → Your reports and progress. If a dispute involves a paid service, keep your order number and payment receipt. You may complain to a body with authority over the matter or seek other remedies available by law. Each party remains responsible for obligations imposed on it by law.
$terms$)
) AS files(locale, source)
) AS documents;

CREATE FUNCTION preserve_service_terms_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Release a new terms edition to change a published document';
END $$;
CREATE TRIGGER immutable_service_terms BEFORE UPDATE OR DELETE ON service_terms_documents
  FOR EACH ROW EXECUTE FUNCTION preserve_service_terms_document();

-- The owner is resolved exclusively by the session created by this exact successful attempt.
ALTER TABLE auth_attempts ADD COLUMN accepted_terms_sha256 text REFERENCES service_terms_documents(sha256),
  ADD CONSTRAINT login_terms_purpose CHECK (accepted_terms_sha256 IS NULL OR purpose IN ('sign_in','switch'));

-- Historical evidence survives credential invalidation and cleanup of transient login state.
CREATE TABLE account_terms_receipts (
  account_id uuid NOT NULL REFERENCES accounts(id),
  document_sha256 text NOT NULL REFERENCES service_terms_documents(sha256),
  source_attempt_id uuid NOT NULL UNIQUE,
  submitted_at timestamptz NOT NULL,
  confirmed_at timestamptz NOT NULL CHECK (confirmed_at >= submitted_at),
  PRIMARY KEY (account_id, document_sha256)
);
