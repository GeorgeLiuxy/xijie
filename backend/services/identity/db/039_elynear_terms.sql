-- English branding update only. Keep the original terms and all receipts intact.
INSERT INTO service_terms_documents(sha256, edition, version, locale, body)
SELECT encode(sha256(convert_to(body, 'UTF8')), 'hex'), 2, '1.1', 'en', body
FROM (SELECT replace(replace($terms$Elynear (西界) Terms of Service
Version 1.1 · December 4, 2026

1. Using Elynear
These terms govern your use of Elynear and your relationship with the operator providing the service. You can record stories about people, collect memories and, where available, interact with AI portrayals. Before deciding whether to create or use an account, you can read these terms, the Privacy Policy and the AI Presence Notice. Versions that offer a local guest experience also let you write a memory on your device. If you are a minor and a feature requires a guardian’s consent by law, review the information together and obtain that consent before using the feature.

2. Your work and the rights of others
You retain your rights in the original text, photos and recordings you create. You allow us to store, display or transmit the material you submit to the extent needed for the features you choose. For example, adding a photo to a person’s profile allows us to display it in that profile within your account. Before using someone else’s image, voice, private experiences or work, make sure you have the necessary rights and obtain permission from the person or other rights holder where required. When writing about someone who has died, respect the wishes they expressed during their lifetime and the privacy of other family members. Do not use Elynear to impersonate or harass anyone, or to expose someone’s private information.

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
$terms$, E'\r\n', E'\n'), E'\r', E'\n') AS body) AS document;
