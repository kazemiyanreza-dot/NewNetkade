/**
 * Netkade IP Static form — inline mobile OTP + 4-step wizard.
 * Keeps Gravity Forms as the form engine; after a successful mobile verification the
 * wizard advances to the next GF page automatically (or submits the form if it has one page).
 */
(function () {
	'use strict';

	if (typeof window.NKIP === 'undefined') {
		return;
	}

	var CFG = window.NKIP;
	var FORM_ID = String(CFG.formId || 24);
	var FIELDS = CFG.fields || { phone: 18, code: 45, token: 46 };
	var ACTIONS = CFG.actions || { send: 'nk_ip_otp_send', verify: 'nk_ip_otp_verify' };
	var i18n = CFG.i18n || {};
	var TOKEN_KEY = 'nk_ip_token_' + FORM_ID;
	var PHONE_KEY = 'nk_ip_phone_' + FORM_ID;

	var state = {
		refs: null,
		cooldownTimer: null,
		ttlTimer: null,
		advanceTimer: null,
		advanceFallback: null
	};

	/* -------------------------------------------------------------- *
	 * Small helpers                                                   *
	 * -------------------------------------------------------------- */

	var q = function (sel, root) {
		return (root || document).querySelector(sel);
	};

	var faDigits = function (value) {
		return String(value == null ? '' : value).replace(/[0-9]/g, function (d) {
			return '۰۱۲۳۴۵۶۷۸۹'.charAt(Number(d));
		});
	};

	var toLatin = function (value) {
		return String(value == null ? '' : value)
			.replace(/[۰-۹]/g, function (d) {
				return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
			})
			.replace(/[٠-٩]/g, function (d) {
				return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d));
			});
	};

	var normalizePhone = function (raw) {
		var phone = toLatin(raw).replace(/[\s\-().]+/g, '');
		if (phone.indexOf('+98') === 0) {
			phone = '0' + phone.slice(3);
		} else if (phone.indexOf('0098') === 0) {
			phone = '0' + phone.slice(4);
		} else if (/^989\d{9}$/.test(phone)) {
			phone = '0' + phone.slice(2);
		}
		return phone;
	};

	var maskPhone = function (phone) {
		phone = String(phone || '');
		if (phone.length < 7) {
			return '***';
		}
		return phone.slice(0, 4) + '***' + phone.slice(-3);
	};

	var storage = {
		get: function (key) {
			try {
				return window.sessionStorage.getItem(key);
			} catch (e) {
				return null;
			}
		},
		set: function (key, value) {
			try {
				window.sessionStorage.setItem(key, value);
			} catch (e) {}
		},
		del: function (key) {
			try {
				window.sessionStorage.removeItem(key);
			} catch (e) {}
		}
	};

	var post = function (action, data) {
		var body = new URLSearchParams();
		body.append('action', action);
		Object.keys(data || {}).forEach(function (k) {
			body.append(k, data[k]);
		});

		return fetch(CFG.ajaxUrl, {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
			body: body.toString()
		}).then(function (res) {
			return res.json().catch(function () {
				return { success: false, data: { message: i18n.networkError || 'خطای ارتباطی' } };
			});
		});
	};

	var setStatus = function (el, text, kind) {
		if (!el) {
			return;
		}
		el.textContent = text || '';
		el.classList.remove('is-error', 'is-ok', 'is-info');
		if (kind) {
			el.classList.add('is-' + kind);
		}
	};

	var clearOtpTimers = function () {
		if (state.cooldownTimer) {
			window.clearInterval(state.cooldownTimer);
			state.cooldownTimer = null;
		}
		if (state.ttlTimer) {
			window.clearInterval(state.ttlTimer);
			state.ttlTimer = null;
		}
		if (state.advanceTimer) {
			window.clearTimeout(state.advanceTimer);
			state.advanceTimer = null;
		}
		if (state.advanceFallback) {
			window.clearTimeout(state.advanceFallback);
			state.advanceFallback = null;
		}
	};

	var getForm = function () {
		return document.getElementById('gform_' + FORM_ID);
	};

	var getVisiblePage = function () {
		var form = getForm();
		if (!form) {
			return 1;
		}
		var pages = form.querySelectorAll('.gform_page');
		for (var i = 0; i < pages.length; i++) {
			var style = window.getComputedStyle(pages[i]);
			if (pages[i].style.display !== 'none' && style.display !== 'none') {
				var m = new RegExp('gform_page_' + FORM_ID + '_(\\d+)').exec(pages[i].id || '');
				if (m) {
					return parseInt(m[1], 10) || 1;
				}
			}
		}
		return 1;
	};

	/* -------------------------------------------------------------- *
	 * Trust strip + step indicator + step state                       *
	 * -------------------------------------------------------------- */

	var STEP_LABELS = ['تأیید موبایل', 'مشخصات درخواست', 'اطلاعات مالک', 'پرداخت'];

	var ensureChrome = function () {
		var wrap = document.getElementById('gform_wrapper_' + FORM_ID);
		if (!wrap) {
			return null;
		}
		var existing = q('.nk-ip-shell');
		if (!existing || !existing.parentNode) {
			var shell = document.createElement('div');
			shell.className = 'nk-ip-shell';
			shell.innerHTML =
				'<ul class="nk-ip-trust" aria-label="مزایای ثبت درخواست">' +
					'<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-2.9 8.2-7 10-4.1-1.8-7-5.5-7-10V6l7-3z"/><path d="M9 12l2.2 2.2L15.5 10"/></svg><span>پرداخت امن آنلاین از طریق درگاه بانکی</span></li>' +
					'<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z"/><path d="M9 8h6M9 12h6"/></svg><span>پیگیری با کد سفارش</span></li>' +
					'<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13a8 8 0 0 1 16 0"/><path d="M4 13v4a2 2 0 0 0 2 2h2v-7H6a2 2 0 0 0-2 1zM20 13v4a2 2 0 0 1-2 2h-2v-7h2a2 2 0 0 1 2 1z"/></svg><span>پشتیبانی ۲۴/۷: <a href="tel:03132648008">۰۳۱-۳۲۶۴۸۰۰۸</a></span></li>' +
				'</ul>' +
				'<ol class="nk-ip-steps" aria-label="مراحل ثبت درخواست">' +
					STEP_LABELS.map(function (label, idx) {
						return '<li class="nk-ip-step" data-step="' + (idx + 1) + '"><span class="nk-ip-step-num" aria-hidden="true">' + faDigits(idx + 1) + '</span><span class="nk-ip-step-label">' + label + '</span></li>';
					}).join('') +
				'</ol>';
			wrap.parentNode.insertBefore(shell, wrap);
			existing = shell;
		}
		return existing;
	};

	var updateSteps = function (page) {
		var shell = ensureChrome();
		if (!shell) {
			return;
		}
		page = parseInt(page, 10) || getVisiblePage();
		if (page < 1 || page > STEP_LABELS.length) {
			page = 1;
		}
		var steps = shell.querySelectorAll('.nk-ip-step');
		Array.prototype.forEach.call(steps, function (el, idx) {
			var step = idx + 1;
			el.classList.toggle('is-current', step === page);
			el.classList.toggle('is-done', step < page);
			if (step === page) {
				el.setAttribute('aria-current', 'step');
			} else {
				el.removeAttribute('aria-current');
			}
		});
	};

	/* -------------------------------------------------------------- *
	 * Token handling                                                  *
	 * -------------------------------------------------------------- */

	var findTokenInputs = function () {
		var form = getForm();
		if (!form) {
			return [];
		}
		var list = form.querySelectorAll('#input_' + FORM_ID + '_' + FIELDS.token + ', [name="input_' + FIELDS.token + '"]');
		return Array.prototype.slice.call(list);
	};

	var setToken = function (token) {
		var form = getForm();
		if (!form) {
			return;
		}
		var inputs = findTokenInputs();
		if (!inputs.length && token) {
			var hidden = document.createElement('input');
			hidden.type = 'hidden';
			hidden.name = 'input_' + FIELDS.token;
			hidden.id = 'input_' + FORM_ID + '_' + FIELDS.token;
			hidden.className = 'nk-otp-token';
			form.appendChild(hidden);
			inputs = [hidden];
		}
		inputs.forEach(function (input) {
			input.value = token || '';
		});
	};

	var advanceOrSubmit = function () {
		var r = state.refs;
		var form = getForm();
		if (!r || !form) {
			return;
		}
		var page = getVisiblePage();
		var scope = document.getElementById('gform_page_' + FORM_ID + '_' + page) || form;
		var nextBtn = scope.querySelector('.gform_next_button') || form.querySelector('.gform_next_button');
		if (nextBtn) {
			nextBtn.click();
			return;
		}
		var submitBtn = document.getElementById('gform_submit_button_' + FORM_ID) || form.querySelector('input[type="submit"].gform_button');
		if (submitBtn) {
			submitBtn.click();
			return;
		}
		if (typeof form.requestSubmit === 'function') {
			form.requestSubmit();
		} else {
			form.submit();
		}
	};

	/* -------------------------------------------------------------- *
	 * Widgets inside step 1                                           *
	 * -------------------------------------------------------------- */

	var buildRefs = function () {
		var form = getForm();
		var wrap = document.getElementById('gform_wrapper_' + FORM_ID);
		if (!form || !wrap) {
			return null;
		}

		var phoneField = document.getElementById('field_' + FORM_ID + '_' + FIELDS.phone);
		var codeField = document.getElementById('field_' + FORM_ID + '_' + FIELDS.code);
		if (!phoneField || !codeField) {
			return null;
		}

		var phoneInput = q('#input_' + FORM_ID + '_' + FIELDS.phone, phoneField) || q('[name="input_' + FIELDS.phone + '"]', phoneField);
		var codeInput = q('#input_' + FORM_ID + '_' + FIELDS.code, codeField) || q('[name="input_' + FIELDS.code + '"]', codeField);
		if (!phoneInput || !codeInput) {
			return null;
		}

		// Accessible mobile-friendly attributes.
		phoneInput.setAttribute('inputmode', 'tel');
		phoneInput.setAttribute('autocomplete', 'tel');
		phoneInput.setAttribute('enterkeyhint', 'send');
		phoneInput.setAttribute('dir', 'ltr');
		phoneInput.setAttribute('maxlength', '13');

		codeInput.setAttribute('inputmode', 'numeric');
		codeInput.setAttribute('autocomplete', 'one-time-code');
		codeInput.setAttribute('enterkeyhint', 'done');
		codeInput.setAttribute('dir', 'ltr');
		codeInput.setAttribute('maxlength', '6');
		codeInput.setAttribute('pattern', '[0-9]*');

		// Wrap mobile input + "send code" button.
		if (!q('.nk-ip-send', phoneField)) {
			var phoneContainer = phoneInput.parentNode;
			var phoneRow = document.createElement('div');
			phoneRow.className = 'nk-ip-phone-row';
			phoneContainer.insertBefore(phoneRow, phoneInput);
			phoneRow.appendChild(phoneInput);

			var sendBtn = document.createElement('button');
			sendBtn.type = 'button';
			sendBtn.className = 'nk-ip-btn nk-ip-btn--soft nk-ip-send';
			sendBtn.textContent = i18n.sendCode || 'دریافت کد تأیید';
			phoneRow.appendChild(sendBtn);

			var phoneStatus = document.createElement('p');
			phoneStatus.className = 'nk-ip-status';
			phoneStatus.setAttribute('aria-live', 'polite');
			phoneContainer.appendChild(phoneStatus);

			var verifiedBox = document.createElement('div');
			verifiedBox.className = 'nk-ip-verified';
			verifiedBox.hidden = true;
			verifiedBox.innerHTML =
				'<span class="nk-ip-verified-text"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 12.2l2.3 2.3 4.7-4.9"/></svg><span class="nk-ip-verified-phone"></span></span>' +
				'<span class="nk-ip-verified-actions"><button type="button" class="nk-ip-linkbtn nk-ip-change">' + (i18n.changePhone || 'تغییر شماره') + '</button><button type="button" class="nk-ip-btn nk-ip-btn--primary nk-ip-advance" hidden>' + (i18n.advance || 'ادامه به مرحله بعد') + '</button></span>';
			phoneContainer.appendChild(verifiedBox);
		}

		// Wrap OTP input + "verify" button.
		if (!q('.nk-ip-verify', codeField)) {
			var codeContainer = codeInput.parentNode;
			var codeRow = document.createElement('div');
			codeRow.className = 'nk-ip-otp-row';
			codeContainer.insertBefore(codeRow, codeInput);
			codeRow.appendChild(codeInput);

			var verifyBtn = document.createElement('button');
			verifyBtn.type = 'button';
			verifyBtn.className = 'nk-ip-btn nk-ip-btn--verify nk-ip-verify';
			verifyBtn.textContent = i18n.verifyCode || 'تأیید کد';
			codeRow.appendChild(verifyBtn);

			var timerEl = document.createElement('div');
			timerEl.className = 'nk-ip-timer';
			timerEl.setAttribute('aria-live', 'off');
			codeContainer.appendChild(timerEl);

			var otpStatus = document.createElement('p');
			otpStatus.className = 'nk-ip-status';
			otpStatus.setAttribute('aria-live', 'polite');
			codeContainer.appendChild(otpStatus);
		}

		codeField.classList.remove('nk-ip-otp-open');

		return {
			form: form,
			wrap: wrap,
			phoneField: phoneField,
			codeField: codeField,
			phoneInput: phoneInput,
			codeInput: codeInput,
			sendBtn: q('.nk-ip-send', phoneField),
			phoneStatus: q('.nk-ip-status', phoneField),
			verifiedBox: q('.nk-ip-verified', phoneField),
			verifiedPhone: q('.nk-ip-verified-phone', phoneField),
			changeBtn: q('.nk-ip-change', phoneField),
			advanceBtn: q('.nk-ip-advance', phoneField),
			verifyBtn: q('.nk-ip-verify', codeField),
			timerEl: q('.nk-ip-timer', codeField),
			otpStatus: q('.nk-ip-status', codeField)
		};
	};

	/* -------------------------------------------------------------- *
	 * Countdown / cooldown                                            *
	 * -------------------------------------------------------------- */

	var startTtlCountdown = function (seconds) {
		if (state.ttlTimer) {
			window.clearInterval(state.ttlTimer);
			state.ttlTimer = null;
		}
		var remaining = Math.max(1, parseInt(seconds, 10) || 120);
		var tick = function () {
			var r = state.refs;
			if (!r) {
				return;
			}
			if (remaining <= 0) {
				window.clearInterval(state.ttlTimer);
				state.ttlTimer = null;
				if (r.timerEl) {
					r.timerEl.textContent = '';
				}
				setStatus(r.otpStatus, i18n.codeExpired || 'اعتبار کد تمام شد؛ لطفاً کد جدید دریافت کنید.', 'error');
				return;
			}
			var mins = Math.floor(remaining / 60);
			var secs = remaining % 60;
			if (r.timerEl) {
				r.timerEl.textContent = (i18n.codeExpires || 'اعتبار کد: %s').replace('%s', faDigits(mins + ':' + (secs < 10 ? '0' : '') + secs));
			}
			remaining -= 1;
		};
		tick();
		state.ttlTimer = window.setInterval(tick, 1000);
	};

	var startCooldown = function (seconds) {
		if (state.cooldownTimer) {
			window.clearInterval(state.cooldownTimer);
			state.cooldownTimer = null;
		}
		var remaining = Math.max(1, Math.ceil(Number(seconds) || Number(CFG.cooldown) || 60));
		var tick = function () {
			var r = state.refs;
			if (!r || !r.sendBtn) {
				return;
			}
			if (remaining <= 0) {
				window.clearInterval(state.cooldownTimer);
				state.cooldownTimer = null;
				r.sendBtn.disabled = false;
				r.sendBtn.textContent = i18n.resendCode || 'ارسال مجدد کد';
				return;
			}
			r.sendBtn.disabled = true;
			r.sendBtn.textContent = (i18n.resendIn || 'ارسال مجدد (%s)').replace('%s', faDigits(remaining));
			remaining -= 1;
		};
		tick();
		state.cooldownTimer = window.setInterval(tick, 1000);
	};

	/* -------------------------------------------------------------- *
	 * Verified / reset states                                         *
	 * -------------------------------------------------------------- */

	var markVerified = function (token, phone, restored) {
		var r = state.refs;
		if (!r) {
			return;
		}
		clearOtpTimers();

		storage.set(TOKEN_KEY, token);
		storage.set(PHONE_KEY, phone);
		setToken(token);

		r.phoneInput.value = phone;
		r.phoneInput.readOnly = true;
		r.sendBtn.hidden = true;
		r.sendBtn.disabled = true;
		r.codeField.classList.remove('nk-ip-otp-open');

		if (r.verifiedPhone) {
			r.verifiedPhone.textContent = (i18n.verified || 'شمارهٔ %s تأیید شد').replace('%s', faDigits(maskPhone(phone)));
		}
		if (r.verifiedBox) {
			r.verifiedBox.hidden = false;
		}
		if (r.advanceBtn) {
			// Fresh verification advances automatically; a restored verification needs a visible continue button.
			r.advanceBtn.hidden = !restored;
		}
		if (r.timerEl) {
			r.timerEl.textContent = '';
		}
		setStatus(r.phoneStatus, '', '');
		setStatus(r.otpStatus, '', '');

		if (!restored) {
			// Advance automatically after a successful verification.
			state.advanceTimer = window.setTimeout(function () {
				advanceOrSubmit();
			}, 450);

			// If the page is still visible shortly afterwards (e.g. server-side validation error),
			// offer a manual continue button so the user is never stuck.
			state.advanceFallback = window.setTimeout(function () {
				var r3 = state.refs;
				if (r3 && r3.advanceBtn && getVisiblePage() === 1 && storage.get(TOKEN_KEY)) {
					r3.advanceBtn.hidden = false;
				}
			}, 1400);
		}
	};

	var resetVerification = function () {
		var r = state.refs;
		if (!r) {
			return;
		}
		clearOtpTimers();
		storage.del(TOKEN_KEY);
		storage.del(PHONE_KEY);
		setToken('');

		r.phoneInput.readOnly = false;
		r.sendBtn.hidden = false;
		r.sendBtn.disabled = false;
		r.sendBtn.textContent = i18n.sendCode || 'دریافت کد تأیید';
		r.verifiedBox.hidden = true;
		r.advanceBtn.hidden = true;
		r.codeField.classList.remove('nk-ip-otp-open');
		r.codeInput.value = '';
		r.timerEl.textContent = '';
		setStatus(r.phoneStatus, '', '');
		setStatus(r.otpStatus, '', '');
		r.phoneInput.focus();
	};

	var restoreState = function () {
		var r = state.refs;
		if (!r) {
			return;
		}
		var token = storage.get(TOKEN_KEY);
		var phone = storage.get(PHONE_KEY);

		if (token && phone) {
			var current = normalizePhone(r.phoneInput.value || '');
			if (!current || current === phone) {
				markVerified(token, phone, true);
				return;
			}
			storage.del(TOKEN_KEY);
			storage.del(PHONE_KEY);
		}

		// Not verified.
		setToken('');
		r.phoneInput.readOnly = false;
		r.sendBtn.hidden = false;
		r.sendBtn.disabled = false;
		r.sendBtn.textContent = i18n.sendCode || 'دریافت کد تأیید';
		r.verifiedBox.hidden = true;
		r.advanceBtn.hidden = true;
		r.codeField.classList.remove('nk-ip-otp-open');
		r.codeInput.value = '';
		r.timerEl.textContent = '';
		setStatus(r.phoneStatus, '', '');
		setStatus(r.otpStatus, '', '');
	};

	/* -------------------------------------------------------------- *
	 * Send / verify flows                                             *
	 * -------------------------------------------------------------- */

	var doSend = function () {
		var r = state.refs;
		if (!r || !r.phoneInput || !r.sendBtn) {
			return;
		}
		var phone = normalizePhone(r.phoneInput.value);
		if (!/^09\d{9}$/.test(phone)) {
			setStatus(r.phoneStatus, i18n.invalidPhone || 'شمارهٔ موبایل معتبر نیست.', 'error');
			r.phoneInput.focus();
			return;
		}
		r.phoneInput.value = phone;
		r.sendBtn.disabled = true;
		r.sendBtn.textContent = i18n.sending || 'در حال ارسال…';
		setStatus(r.phoneStatus, '', '');

		post(ACTIONS.send, { phone: phone })
			.then(function (res) {
				var r2 = state.refs;
				if (!r2) {
					return;
				}
				if (!res || !res.success) {
					var data = (res && res.data) || {};
					setStatus(r2.phoneStatus, data.message || i18n.networkError, 'error');
					r2.sendBtn.disabled = false;
					r2.sendBtn.textContent = i18n.sendCode || 'دریافت کد تأیید';
					if (data.retry_after) {
						startCooldown(Number(data.retry_after));
					}
					return;
				}
				var payload = res.data || {};
				setStatus(r2.phoneStatus, payload.message || i18n.codeSent || 'کد تأیید پیامک شد.', 'ok');
				r2.codeField.classList.add('nk-ip-otp-open');
				r2.timerEl.textContent = '';
				setStatus(r2.otpStatus, '', '');
				startCooldown(Number(payload.cooldown) || Number(CFG.cooldown) || 60);
				startTtlCountdown(Number(payload.expires) || Number(CFG.otpTtl) || 120);
				try {
					r2.codeInput.focus();
				} catch (e) {}
			})
			.catch(function () {
				var r3 = state.refs;
				if (!r3) {
					return;
				}
				setStatus(r3.phoneStatus, i18n.networkError, 'error');
				r3.sendBtn.disabled = false;
				r3.sendBtn.textContent = i18n.sendCode || 'دریافت کد تأیید';
			});
	};

	var doVerify = function () {
		var r = state.refs;
		if (!r || !r.phoneInput || !r.verifyBtn) {
			return;
		}
		var phone = normalizePhone(r.phoneInput.value);
		var code = toLatin(r.codeInput.value).replace(/\D+/g, '').slice(0, 6);

		if (!/^09\d{9}$/.test(phone)) {
			setStatus(r.otpStatus, i18n.invalidPhone || 'شمارهٔ موبایل معتبر نیست.', 'error');
			return;
		}
		if (!/^\d{6}$/.test(code)) {
			setStatus(r.otpStatus, i18n.enterCode || 'لطفاً کد تأیید ۶ رقمی پیامک‌شده را وارد کنید.', 'error');
			r.codeInput.focus();
			return;
		}

		r.verifyBtn.disabled = true;
		r.verifyBtn.textContent = i18n.verifying || 'در حال بررسی…';
		setStatus(r.otpStatus, '', '');

		post(ACTIONS.verify, { phone: phone, code: code })
			.then(function (res) {
				var r2 = state.refs;
				if (!r2) {
					return;
				}
				r2.verifyBtn.disabled = false;
				r2.verifyBtn.textContent = i18n.verifyCode || 'تأیید کد';
				if (!res || !res.success) {
					var msg = (res && res.data && res.data.message) || i18n.networkError;
					setStatus(r2.otpStatus, msg, 'error');
					return;
				}
				r2.codeInput.value = code;
				markVerified(res.data.token, phone, false);
			})
			.catch(function () {
				var r3 = state.refs;
				if (!r3) {
					return;
				}
				r3.verifyBtn.disabled = false;
				r3.verifyBtn.textContent = i18n.verifyCode || 'تأیید کد';
				setStatus(r3.otpStatus, i18n.networkError, 'error');
			});
	};

	/* -------------------------------------------------------------- *
	 * Events                                                          *
	 * -------------------------------------------------------------- */

	var syncChoiceCards = function (form) {
		if (!form) {
			return;
		}
		var choices = form.querySelectorAll('.gchoice');
		Array.prototype.forEach.call(choices, function (choice) {
			var input = choice.querySelector('input[type="radio"], input[type="checkbox"]');
			if (input) {
				choice.classList.toggle('is-selected', !!input.checked);
			}
		});
	};

	var bindEvents = function (refs) {
		var form = refs.form;

		if (form.dataset.nkIpChoices !== '1') {
			form.dataset.nkIpChoices = '1';
			form.addEventListener('change', function () {
				syncChoiceCards(form);
			});
		}
		syncChoiceCards(form);

		if (refs.sendBtn && refs.sendBtn.dataset.nkIpBound !== '1') {
			refs.sendBtn.dataset.nkIpBound = '1';
			refs.sendBtn.addEventListener('click', doSend);
		}

		if (refs.verifyBtn && refs.verifyBtn.dataset.nkIpBound !== '1') {
			refs.verifyBtn.dataset.nkIpBound = '1';
			refs.verifyBtn.addEventListener('click', doVerify);
		}

		if (refs.changeBtn && refs.changeBtn.dataset.nkIpBound !== '1') {
			refs.changeBtn.dataset.nkIpBound = '1';
			refs.changeBtn.addEventListener('click', resetVerification);
		}

		if (refs.advanceBtn && refs.advanceBtn.dataset.nkIpBound !== '1') {
			refs.advanceBtn.dataset.nkIpBound = '1';
			refs.advanceBtn.addEventListener('click', advanceOrSubmit);
		}

		if (refs.phoneInput && refs.phoneInput.dataset.nkIpBound !== '1') {
			refs.phoneInput.dataset.nkIpBound = '1';
			refs.phoneInput.addEventListener('input', function () {
				var r = state.refs;
				if (!r || r.phoneInput.readOnly) {
					return;
				}
				var latin = toLatin(r.phoneInput.value);
				if (latin !== r.phoneInput.value) {
					r.phoneInput.value = latin;
				}
				setStatus(r.phoneStatus, '', '');
				if (storage.get(TOKEN_KEY)) {
					var storedPhone = storage.get(PHONE_KEY);
					if (storedPhone && normalizePhone(r.phoneInput.value) !== storedPhone) {
						resetVerification();
					}
				}
			});
			refs.phoneInput.addEventListener('keydown', function (ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					var r = state.refs;
					if (!r) {
						return;
					}
					if (storage.get(TOKEN_KEY)) {
						advanceOrSubmit();
					} else if (r.sendBtn && !r.sendBtn.disabled && !r.sendBtn.hidden) {
						doSend();
					}
				}
			});
		}

		if (refs.codeInput && refs.codeInput.dataset.nkIpBound !== '1') {
			refs.codeInput.dataset.nkIpBound = '1';
			refs.codeInput.addEventListener('input', function () {
				var r = state.refs;
				if (!r) {
					return;
				}
				var clean = toLatin(r.codeInput.value).replace(/\D+/g, '').slice(0, 6);
				if (clean !== r.codeInput.value) {
					r.codeInput.value = clean;
				}
				setStatus(r.otpStatus, '', '');
			});
			refs.codeInput.addEventListener('keydown', function (ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					doVerify();
				}
			});
		}
	};

	/* -------------------------------------------------------------- *
	 * Init + Gravity Forms AJAX hook                                  *
	 * -------------------------------------------------------------- */

	var init = function (currentPage) {
		var shell = ensureChrome();
		if (!shell) {
			return;
		}
		var refs = buildRefs();
		if (refs) {
			state.refs = refs;
			bindEvents(refs);
			restoreState();
		}
		updateSteps(currentPage || getVisiblePage());
	};

	var scheduleInit = function (currentPage, delay) {
		window.setTimeout(function () {
			state.refs = null;
			init(currentPage);
		}, typeof delay === 'number' ? delay : 30);
	};

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () {
			init(0);
		});
	} else {
		init(0);
	}
	window.addEventListener('load', function () {
		init(0);
	});

	if (window.jQuery) {
		window.jQuery(document).on('gform_post_render', function (ev, formId, currentPage) {
			if (String(formId) !== FORM_ID) {
				return;
			}
			scheduleInit(Number(currentPage) || 0, 30);
		});
	}
	document.addEventListener('gform_post_render', function (ev) {
		var detail = ev && ev.detail ? ev.detail : null;
		if (detail && String(detail.formId) === FORM_ID) {
			scheduleInit(Number(detail.currentPage) || 0, 30);
		}
	});
})();
