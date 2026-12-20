// Sahl Frontend Script & API Handlers

// STATE MANAGEMENT
const DEFAULT_TITLE = document.title;
let activeView = 'home';
let activeListingId = null;
let listingReturnView = 'browse';
let browseRecommendationIds = [];
let currentSelectedListingForBuy = null;
let currentUser = null;
let pendingPostAdIntent = false;
let editingListingId = null;
let categoryDefinitions = [];
let selectedSubscriptionPlan = null;
let subscriptionData = null;
let subscriptionRenewing = false;

let listingsData = [];
let stationsData = [];
let favoriteIds = new Set();

// API ENDPOINT CONSTANT (same-origin when frontend is served by Flask)
const API_BASE_URL = '/api';

const SESSION_KEY = 'sahl_session';
let authToken = null;
let authMode = 'signin';

// Escape anything user-supplied before putting it into innerHTML
function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Map backend field names onto the ones the UI renders
// Ads without a photo have a placehold.co picture with the title drawn inside it. That service
// cannot render Arabic (boxes) and scrambles mixed text, so draw a text-free placeholder instead.
const PLACEHOLDER_COLORS = {
    'Electronics & Computers': ['#ccfbf1', '#0f766e'],
    'Phones & Tablets': ['#e0f2fe', '#0369a1'],
    'Fashion & Accessories': ['#ffe4e6', '#be123c'],
    'Home & Furniture': ['#fef3c7', '#b45309'],
    'Baby & Kids': ['#e0e7ff', '#4338ca'],
    'Sports & Outdoors': ['#dcfce7', '#166534'],
    'Vehicles & Automotive': ['#fee2e2', '#991b1b'],
    'Books, Hobbies & Other': ['#f3e8ff', '#7e22ce'],
};

function placeholderImage(category) {
    const [bg, fg] = PLACEHOLDER_COLORS[category] || ['#f1f5f9', '#475569'];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">` +
        `<rect width="400" height="300" fill="${bg}"/>` +
        `<g fill="${fg}" opacity="0.4"><rect x="150" y="105" width="100" height="80" rx="10" fill="none" stroke="${fg}" stroke-width="8"/>` +
        `<circle cx="180" cy="135" r="10"/><path d="M158 178l30-28 20 18 14-12 28 22z"/></g></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function normalizeListing(l) {
    const gov = l.gov || l.governorate || 'Cairo';
    const image = String(l.image || '').includes('placehold.co') ? placeholderImage(l.category) : l.image;
    return { ...l, image, gov, station: l.station || `${gov} Station Drop-Off`, views: l.views || 1, price: Number(l.price) || 0 };
}

function normalizeStation(s) {
    return { ...s, gov: s.gov || s.governorate || '', hours: s.hours || 'See station', capacity: s.capacity || '—', phone: s.phone || '—' };
}

function normalizeParcel(p) {
    if (!p) return null;
    const steps = (p.history || []).map(h => ({ time: h.time, title: h.step, desc: `${p.origin} → ${p.destination}`, done: true }));
    if (!/^(Completed|Cancelled|Ready for pickup)/.test(p.status || '')) {
        steps.push({ time: p.estimatedDelivery ? `ETA ${p.estimatedDelivery}` : 'Pending', title: `Heading to ${p.destination}`, desc: p.status, done: false });
    }
    return { item: p.item, price: p.price || 'Held in escrow', status: p.status, steps };
}

// THEME (dark mode)
function updateThemeIcon() {
    const icon = document.getElementById('theme-icon');
    if (icon) icon.className = `fa-solid ${document.documentElement.classList.contains('dark') ? 'fa-sun' : 'fa-moon'} text-base`;
}

function toggleTheme() {
    const dark = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem('sahl_theme', dark ? 'dark' : 'light'); } catch (e) {}
    updateThemeIcon();
}

// SESSION HELPERS
function saveSession() {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify({ token: authToken, user: currentUser })); } catch (e) {}
}

function restoreSession() {
    try {
        const s = JSON.parse(localStorage.getItem(SESSION_KEY));
        if (s && s.token && s.user && s.user.name) {
            authToken = s.token;
            currentUser = s.user;
        }
    } catch (e) {}
    updateUserUI();
}

function updateUserUI() {
    const label = document.getElementById('user-btn-label');
    if (label) label.innerText = currentUser ? currentUser.name.split(' ')[0] : 'Sign In';

    const signedIn = Boolean(currentUser && authToken);
    const logoutButton = document.getElementById('logout-button');
    if (logoutButton) logoutButton.classList.toggle('hidden', !signedIn);
    const mobileLogoutButton = document.getElementById('mobile-logout-button');
    if (mobileLogoutButton) mobileLogoutButton.classList.toggle('hidden', !signedIn);
    const ids = ['nav-home', 'nav-favorites', 'nav-my-products', 'nav-my-orders', 'nav-subscriptions', 'nav-post-ad'];
    ids.forEach(id => {
        const element = document.getElementById(id);
        if (!element) return;
        element.classList.toggle('hidden', !signedIn);
    });

    ['mobile-nav-home', 'mobile-nav-favorites', 'mobile-nav-my-products', 'mobile-nav-my-orders', 'mobile-nav-subscriptions', 'mobile-nav-post-ad'].forEach(id => {
        const element = document.getElementById(id);
        if (element) element.classList.toggle('hidden', !signedIn);
    });
    ['mobile-nav-signin', 'mobile-nav-signup'].forEach(id => {
        const element = document.getElementById(id);
        if (element) element.classList.toggle('hidden', signedIn);
    });
}

function handleUserButton() {
    if (!currentUser) {
        navigateTo('auth');
    }
}

function signOut(silent = false) {
    if (authToken) {
        fetch(`${API_BASE_URL}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${authToken}` } }).catch(() => {});
    }
    authToken = null;
    currentUser = null;
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
    updateUserUI();
    onIdentityChanged();
    if (!silent) {
        showToast('Signed out', 'success');
        navigateTo('home');
    }
}

function showAuthError(msg) {
    const el = document.getElementById('auth-error');
    if (el) { el.innerText = msg; el.classList.remove('hidden'); }
}

function clearAuthError() {
    const el = document.getElementById('auth-error');
    if (el) el.classList.add('hidden');
}

// INITIALIZATION ON LOAD
window.addEventListener('DOMContentLoaded', () => {
    restoreSession();
    updateThemeIcon();
    initSearchPanel();
    fetchCategories();
    renderRecommended(); // starts straight away, in parallel with the listings request
    fetchListings();
    fillGovernorateSelects();
    fetchStations();
    loadFavorites();
});

// BACKEND API INTEGRATIONS WITH FALLBACK DATA
async function fetchListings() {
    try {
        const response = await fetch(`${API_BASE_URL}/listings`);
        if (response.ok) {
            listingsData = ((await response.json()).listings || []).map(normalizeListing);
        } else {
            throw new Error('API request failed');
        }
    } catch (e) {
        console.warn('Backend API offline. Using static client fallback data.', e);
        listingsData = getFallbackListings().map(normalizeListing);
    }
    refreshBrowseRecommendations();
    renderBrowsePage();
    if (/^#listing-\d+$/.test(location.hash)) routeFromHash();
}

async function fetchStations() {
    try {
        const response = await fetch(`${API_BASE_URL}/stations`);
        if (response.ok) {
            stationsData = ((await response.json()).stations || []).map(normalizeStation);
        } else {
            throw new Error('API request failed');
        }
    } catch (e) {
        console.warn('Backend API offline. Using static station fallback data.', e);
        stationsData = getFallbackStations();
    }
    renderStationsList(stationsData);
}

// ROUTER / VIEW SWITCHING LOGIC
function navigateTo(viewId) {
    activeView = viewId;
    if (viewId !== 'listing') {
        document.title = DEFAULT_TITLE;
        if (location.hash.startsWith('#listing-')) {
            try { history.replaceState(null, '', location.href.split('#')[0]); } catch (e) {}
        }
    }
    document.querySelectorAll('.spa-view').forEach(view => {
        view.classList.add('hidden');
    });

    const targetView = document.getElementById(`view-${viewId}`);
    if (targetView) {
        targetView.classList.remove('hidden');
    }

    if (viewId !== 'auth' && !pendingPostAdIntent) {
        hideAuthNotice();
    }

    document.querySelectorAll('.nav-btn').forEach(btn => {
        btn.classList.remove('text-sahl-600', 'font-bold');
    });
    const activeBtn = document.getElementById(`nav-${viewId}`);
    if (activeBtn) {
        activeBtn.classList.add('text-sahl-600', 'font-bold');
    }

    if (viewId === 'favorites') renderFavoritesPage();
    if (viewId === 'my-products') loadMyProducts();
    if (viewId === 'my-orders') loadMyOrders();
    if (viewId === 'subscriptions') loadSubscriptions();
    if (viewId === 'browse') {
        refreshBrowseRecommendations();
        renderBrowsePage();
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function toggleMobileMenu() {
    const menu = document.getElementById('mobile-menu');
    if (menu) {
        menu.classList.toggle('hidden');
    }
}

// SUB-TAB SWITCHING
function switchStationTab(tab) {
    const expSub = document.getElementById('subtab-explorer');
    const trackSub = document.getElementById('subtab-tracker');
    const btnExp = document.getElementById('tab-btn-explorer');
    const btnTrack = document.getElementById('tab-btn-tracker');

    if (tab === 'explorer') {
        expSub.classList.remove('hidden');
        trackSub.classList.add('hidden');
        btnExp.className = "px-4 py-2 rounded-lg bg-white text-sahl-700 shadow-sm transition-all";
        btnTrack.className = "px-4 py-2 rounded-lg text-slate-600 hover:text-slate-900 transition-all";
    } else {
        expSub.classList.add('hidden');
        trackSub.classList.remove('hidden');
        btnTrack.className = "px-4 py-2 rounded-lg bg-white text-sahl-700 shadow-sm transition-all";
        btnExp.className = "px-4 py-2 rounded-lg text-slate-600 hover:text-slate-900 transition-all";
    }
}

// AUTH GUARD & POST AD MODAL
async function openPostAdModal() {
    if (!currentUser) {
        pendingPostAdIntent = true;
        showAuthNotice("Please sign in or create an account to post a classified ad on Sahl.");
        showToast("Account required to post an ad", "error");
        navigateTo('auth');
        return;
    }
    try {
        const response = await fetch(`${API_BASE_URL}/subscription`, { headers: authHeaders() });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Subscription is required');
        const subscription = data.subscription;
        if (!subscription || Number(subscription.remaining_days) <= 0) {
            showToast('Choose or renew a subscription plan before publishing.', 'error');
            navigateTo('subscriptions');
            return;
        }
    } catch (err) {
        showToast(err.message || 'Choose a subscription plan before publishing.', 'error');
        navigateTo('subscriptions');
        return;
    }
    editingListingId = null;
    document.getElementById('post-modal-title').innerText = 'Add a Product';
    document.querySelector('#post-ad-modal button[type="submit"]').innerText = 'Publish Product & Get Station Barcode';
    const form = document.querySelector('#post-ad-modal form');
    form?.reset();
    setKeywordSelection('');
    document.getElementById('keyword-menu')?.classList.add('hidden');
    document.getElementById('post-image-preview')?.classList.add('hidden');
    document.getElementById('post-ad-modal').classList.remove('hidden');
}

function closePostAdModal() {
    editingListingId = null;
    document.getElementById('post-ad-modal').classList.add('hidden');
}

function showAuthNotice(msg) {
    const banner = document.getElementById('auth-notice-banner');
    const msgEl = document.getElementById('auth-notice-message');
    if (banner && msgEl) {
        msgEl.innerText = msg;
        banner.classList.remove('hidden');
    }
}

function hideAuthNotice() {
    const banner = document.getElementById('auth-notice-banner');
    if (banner) {
        banner.classList.add('hidden');
    }
}

function previewPostImage(event) {
    const file = event.target.files?.[0];
    const preview = document.getElementById('post-image-preview');
    if (!file || !preview) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        event.target.value = '';
        preview.classList.add('hidden');
        showToast('Please choose a JPEG, PNG, or WebP image.', 'error');
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        event.target.value = '';
        preview.classList.add('hidden');
        showToast('The image must be 5 MB or smaller.', 'error');
        return;
    }
    preview.src = URL.createObjectURL(file);
    preview.classList.remove('hidden');
}

function readImageAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

async function fetchCategories() {
    try {
        const response = await fetch(`${API_BASE_URL}/categories`);
        const data = await response.json();
        if (!response.ok) return;
        categoryDefinitions = data.categories || [];
        const postCategory = document.getElementById('post-category');
        const browseCategory = document.getElementById('browse-category-filter');
        if (postCategory) {
            postCategory.innerHTML = '<option value="">Select category</option>' +
                categoryDefinitions.map(category => `<option value="${esc(category.name)}">${esc(category.name)}</option>`).join('');
        }
        if (browseCategory) {
            browseCategory.innerHTML = '<option value="All">All Categories</option>' +
                categoryDefinitions.map(category => `<option value="${esc(category.name)}">${esc(category.name)}</option>`).join('');
        }
    } catch (err) {
        console.warn('Could not load category definitions', err);
    }
}

function selectedCategory() {
    const name = document.getElementById('post-category')?.value || '';
    return categoryDefinitions.find(category => category.name === name);
}

function onPostCategoryChanged(savedSubcategory = '') {
    const category = selectedCategory();
    const subcategory = document.getElementById('post-subcategory');
    if (!subcategory) return;
    subcategory.innerHTML = '<option value="">Select subcategory</option>' +
        (category?.subcategories || []).map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
    subcategory.value = savedSubcategory;
    document.getElementById('post-category-attributes').classList.add('hidden');
    onPostSubcategoryChanged();
}

function onPostSubcategoryChanged() {
    const category = selectedCategory();
    const subcategoryName = document.getElementById('post-subcategory')?.value || '';
    const attributesContainer = document.getElementById('post-category-attributes');
    if (!category || !subcategoryName) {
        attributesContainer?.classList.add('hidden');
        buildKeywordMenu(category?.keywords || [], []);
        return;
    }
    const attributes = [...new Set([...COMMON_CATEGORY_ATTRIBUTES, ...(category.attributes || [])])]
        .filter(name => name !== 'Condition');
    if (attributesContainer) {
        attributesContainer.innerHTML = attributes.map(name => `
            <div>
                <label class="block font-bold text-slate-700 mb-1">${esc(name)}</label>
                <input type="text" data-product-attribute="${esc(name)}" class="w-full text-xs p-3 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-sahl-600">
            </div>
        `).join('');
        attributesContainer.classList.remove('hidden');
    }
    fetch(`${API_BASE_URL}/categories/${encodeURIComponent(category.name)}`)
        .then(response => response.json())
        .then(data => {
            const subcategory = data.subcategories?.[subcategoryName];
            buildKeywordMenu([...(subcategory?.suggested_keywords || []), ...(category.keywords || [])], []);
        })
        .catch(() => buildKeywordMenu(category.keywords || [], []));
}

const COMMON_CATEGORY_ATTRIBUTES = ['Brand', 'Model', 'Price', 'Color', 'Location', 'Description'];

function buildKeywordMenu(keywords, selected = []) {
    const menu = document.getElementById('keyword-menu');
    if (!menu) return;
    const unique = [...new Set([...keywords, ...selected].map(value => String(value).trim()).filter(Boolean))];
    menu.innerHTML = unique.map(value => `
        <label class="flex items-center gap-2 px-2 py-2 rounded-lg hover:bg-slate-50 cursor-pointer">
            <input type="checkbox" value="${esc(value)}" onchange="syncKeywordSelection()"> ${esc(value)}
        </label>
    `).join('') + `
        <div class="flex gap-2 p-2 border-t border-slate-100 mt-1">
            <input type="text" id="custom-keyword" maxlength="50" placeholder="Custom keyword"
                class="flex-1 text-xs px-2 py-2 border border-slate-200 rounded-lg">
            <button type="button" onclick="addCustomKeyword()" class="text-xs font-bold text-sahl-700 px-2">Add</button>
        </div>
    `;
    setKeywordSelection(selected);
}

function addCustomKeyword() {
    const input = document.getElementById('custom-keyword');
    const value = input?.value.trim();
    if (!value) return;
    const normalized = value.toLowerCase();
    const existing = [...document.querySelectorAll('#keyword-menu input[type="checkbox"]')].find(
        checkbox => checkbox.value.toLowerCase() === normalized
    );
    if (existing) existing.checked = true;
    else {
        const menu = document.getElementById('keyword-menu');
        const customRow = input.closest('div');
        const label = document.createElement('label');
        label.className = 'flex items-center gap-2 px-2 py-2 rounded-lg hover:bg-slate-50 cursor-pointer';
        label.innerHTML = `<input type="checkbox" value="${esc(value)}" checked onchange="syncKeywordSelection()"> ${esc(value)}`;
        menu.insertBefore(label, customRow);
    }
    input.value = '';
    syncKeywordSelection();
}

function toggleKeywordMenu() {
    document.getElementById('keyword-menu')?.classList.toggle('hidden');
}

function syncKeywordSelection() {
    const selected = [...document.querySelectorAll('#keyword-menu input[type="checkbox"]:checked')].map(input => input.value);
    document.getElementById('post-keywords').value = selected.join(', ');
    document.getElementById('keyword-menu-label').textContent = selected.length ? selected.join(', ') : 'Select keywords';
}

function setKeywordSelection(keywords) {
    const values = new Set(String(keywords || '').split(',').map(value => value.trim()).filter(Boolean));
    document.querySelectorAll('#keyword-menu input[type="checkbox"]').forEach(input => {
        input.checked = [...values].some(value => value.toLowerCase() === input.value.toLowerCase());
    });
    syncKeywordSelection();
}

document.addEventListener('click', event => {
    const menu = document.getElementById('keyword-menu');
    const button = document.getElementById('keyword-menu-button');
    if (menu && button && !menu.classList.contains('hidden') && !menu.contains(event.target) && !button.contains(event.target)) {
        menu.classList.add('hidden');
    }
});

async function handlePostAdSubmit(e) {
    e.preventDefault();
    if (!currentUser || !authToken) {
        showToast("Your session expired. Please sign in again.", "error");
        closePostAdModal();
        navigateTo('auth');
        return;
    }

    const payload = {
        title: document.getElementById('post-title').value.trim(),
        price: parseFloat(document.getElementById('post-price').value),
        category: document.getElementById('post-category').value,
        subcategory: document.getElementById('post-subcategory').value,
        condition: document.getElementById('post-condition').value,
        governorate: document.getElementById('post-gov').value,
        keywords: document.getElementById('post-keywords').value.trim(),
        attributes: Object.fromEntries(
            [...document.querySelectorAll('[data-product-attribute]')]
                .map(input => [input.dataset.productAttribute, input.value.trim()])
                .filter(([, value]) => value)
        )
    };

    if (!payload.keywords) {
        showToast('Select at least one recommendation keyword.', 'error');
        toggleKeywordMenu();
        return;
    }
    if (!payload.category || !payload.subcategory) {
        showToast('Select a category and subcategory.', 'error');
        return;
    }

    const imageFile = document.getElementById('post-image')?.files?.[0];
    if (imageFile) {
        try {
            payload.image = await readImageAsDataUrl(imageFile);
        } catch (err) {
            showToast('Could not read the selected image.', 'error');
            return;
        }
    }

    const editing = editingListingId !== null;
    try {
        const response = await fetch(editing ? `${API_BASE_URL}/listings/${editingListingId}` : `${API_BASE_URL}/listings`, {
            method: editing ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
            body: JSON.stringify(payload)
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401) {
            signOut(true);
            closePostAdModal();
            showToast("Your session expired. Please sign in again.", "error");
            navigateTo('auth');
            return;
        }
        if (!response.ok || !data.listing) {
            showToast(data.message || "Could not publish your ad.", "error");
            return;
        }
        const updated = normalizeListing(data.listing);
        if (editingListingId !== null) {
            listingsData = listingsData.map(item => Number(item.id) === Number(updated.id) ? updated : item);
        } else {
            listingsData.unshift(updated);
        }
    } catch (err) {
        showToast("Can't reach the server. Your ad was not published.", "error");
        return;
    }

    renderBrowsePage();
    closePostAdModal();
    e.target.reset();
    setKeywordSelection('');
    const preview = document.getElementById('post-image-preview');
    if (preview) {
        preview.removeAttribute('src');
        preview.classList.add('hidden');
    }
    showToast(editing ? "Product updated successfully!" : "Product published successfully!", "success");
}

async function loadMyProducts() {
    const grid = document.getElementById('my-products-grid');
    if (!grid) return;
    if (!authToken) {
        grid.innerHTML = '<p class="col-span-full text-center text-slate-500 py-12">Sign in to manage your products.</p>';
        return;
    }
    try {
        const response = await fetch(`${API_BASE_URL}/listings/mine`, {
            headers: authHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Could not load products');
        const items = (data.listings || []).map(normalizeListing);
        grid.innerHTML = items.length ? items.map(item => `
            <article class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <img src="${esc(item.image)}" alt="${esc(item.title)}" class="w-full h-44 object-cover" onerror="this.src='https://placehold.co/400x300/f1f5f9/0f172a?text=Product'">
                <div class="p-4">
                    <h3 class="font-bold text-slate-900 truncate">${esc(item.title)}</h3>
                    <p class="text-sahl-700 font-extrabold mt-1">${Number(item.price).toLocaleString()} EGP</p>
                    <p class="text-xs text-slate-500 mt-1">${esc(item.category)} • ${esc(item.condition)}</p>
                    <div class="grid grid-cols-2 gap-2 mt-4">
                        <button onclick="openEditProduct(${Number(item.id)})" class="py-2 rounded-lg border border-sahl-600 text-sahl-700 text-xs font-bold hover:bg-sahl-50">Edit</button>
                        <button onclick="deleteMyProduct(${Number(item.id)})" class="py-2 rounded-lg border border-rose-200 text-rose-600 text-xs font-bold hover:bg-rose-50">Delete</button>
                    </div>
                </div>
            </article>
        `).join('') : `
            <p class="col-span-full text-center text-slate-500 py-12">You have not published any products yet.</p>
        `;
    } catch (err) {
        grid.innerHTML = '<p class="col-span-full text-center text-rose-600 py-12">Could not load your products.</p>';
    }
}

function openEditProduct(id) {
    const item = listingsData.find(value => Number(value.id) === Number(id));
    if (!item) return;
    editingListingId = Number(id);
    document.getElementById('post-modal-title').innerText = 'Edit Product';
    document.querySelector('#post-ad-modal button[type="submit"]').innerText = 'Save Product Changes';
    document.getElementById('post-title').value = item.title || '';
    document.getElementById('post-price').value = item.price || '';
    const legacyCategoryMap = {
        'Electronics': 'Electronics & Computers',
        'Mobile Phones': 'Phones & Tablets',
        'Fashion': 'Fashion & Accessories',
        'Home & Furniture': 'Home & Furniture',
        'Baby Items': 'Baby & Kids',
    };
    document.getElementById('post-category').value = legacyCategoryMap[item.category] || item.category || '';
    onPostCategoryChanged(item.subcategory || '');
    setTimeout(() => {
        Object.entries(item.attributes || {}).forEach(([name, value]) => {
            const input = document.querySelector(`[data-product-attribute="${CSS.escape(name)}"]`);
            if (input) input.value = value;
        });
    }, 0);
    document.getElementById('post-condition').value = item.condition || 'Like New';
    document.getElementById('post-gov').value = item.gov || 'Cairo';
    setKeywordSelection(item.keywords || '');
    document.getElementById('post-image').value = '';
    const preview = document.getElementById('post-image-preview');
    if (preview) {
        preview.src = item.image || '';
        preview.classList.toggle('hidden', !item.image);
    }
    document.getElementById('post-ad-modal').classList.remove('hidden');
}

async function deleteMyProduct(id) {
    if (!confirm('Delete this product permanently?')) return;
    try {
        const response = await fetch(`${API_BASE_URL}/listings/${id}`, {
            method: 'DELETE',
            headers: authHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Could not delete product');
        listingsData = listingsData.filter(item => Number(item.id) !== Number(id));
        await loadMyProducts();
        renderBrowsePage();
        showToast('Product deleted', 'success');
    } catch (err) {
        showToast(err.message || 'Could not delete product', 'error');
    }
}

async function loadSubscriptions() {
    const status = document.getElementById('subscription-status');
    const grid = document.getElementById('subscription-plans');
    if (!status || !grid) return;
    if (!authToken) {
        status.innerHTML = '<p class="text-sm text-slate-500">Sign in to manage your subscription.</p>';
        grid.innerHTML = '';
        return;
    }
    try {
        const response = await fetch(`${API_BASE_URL}/subscription`, { headers: authHeaders() });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401) {
            signOut(true);
            status.innerHTML = '<p class="text-sm text-slate-500">Your session expired. Sign in again to manage your subscription.</p>';
            grid.innerHTML = '';
            return;
        }
        if (!response.ok) throw new Error(data.message || 'Could not load subscription');
        subscriptionData = data.subscription;
        const current = subscriptionData.plan_name;
        status.innerHTML = `
            <div class="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
                <div>
                    <p class="text-xs font-bold text-sahl-600 uppercase">Current Plan</p>
                    <h2 class="text-xl font-extrabold text-slate-900">${esc(current)} Plan</h2>
                    <p class="text-xs text-slate-500 mt-1">Expires ${esc(subscriptionData.expires_at)} • ${Number(subscriptionData.remaining_days)} days remaining</p>
                </div>
                <button type="button" onclick="selectSubscription('${esc(current)}')" class="border border-sahl-600 text-sahl-700 font-bold text-xs px-4 py-2.5 rounded-lg hover:bg-sahl-50">
                    Renew ${esc(current)}
                </button>
            </div>
        `;
        grid.innerHTML = Object.entries(data.plans).map(([name, plan]) => {
            const isCurrent = name === current;
            return `
                <article class="bg-white border ${isCurrent ? 'border-sahl-600 ring-2 ring-sahl-100' : 'border-slate-200'} rounded-2xl p-5 shadow-sm">
                    ${isCurrent ? '<span class="inline-block mb-3 text-[10px] font-extrabold uppercase text-sahl-700 bg-sahl-50 px-2 py-1 rounded-full">Current Plan</span>' : ''}
                    <h3 class="text-lg font-extrabold text-slate-900">${esc(name)}</h3>
                    <p class="text-2xl font-black text-sahl-700 mt-3">${Number(plan.price).toLocaleString()} <span class="text-sm font-bold">EGP</span></p>
                    <p class="text-xs text-slate-500 mt-1">${Number(plan.duration)} days</p>
                    <button type="button" onclick="selectSubscription('${esc(name)}')"
                        class="w-full mt-5 ${isCurrent ? 'bg-slate-100 text-slate-600' : 'bg-sahl-600 hover:bg-sahl-700 text-white'} font-bold text-xs py-3 rounded-xl">
                        ${isCurrent ? 'Renew Plan' : 'Choose Plan'}
                    </button>
                </article>
            `;
        }).join('');
    } catch (err) {
        status.innerHTML = '<p class="text-sm text-rose-600">Could not load subscription details.</p>';
        grid.innerHTML = '';
    }
}

function closeSubscriptionCheckout() {
    document.getElementById('subscription-checkout-modal')?.classList.add('hidden');
    selectedSubscriptionPlan = null;
}

async function selectSubscription(planName) {
    selectedSubscriptionPlan = planName;
    if (planName === 'Free') {
        await activateSubscription('Free', null);
        return;
    }
    const prices = { Basic: 99, Premium: 199, Business: 399 };
    document.getElementById('checkout-plan-name').textContent = `${planName} Plan`;
    document.getElementById('checkout-plan-price').textContent = `${prices[planName]} EGP`;
    document.getElementById('subscription-checkout-modal')?.classList.remove('hidden');
}

async function paySubscription() {
    if (!selectedSubscriptionPlan) return;
    const method = document.querySelector('input[name="subscription-payment"]:checked')?.value;
    await activateSubscription(selectedSubscriptionPlan, method);
}

async function activateSubscription(planName, paymentMethod) {
    if (subscriptionRenewing) return;
    subscriptionRenewing = true;
    try {
        const response = await fetch(`${API_BASE_URL}/subscription/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify({ plan_name: planName, payment_method: paymentMethod })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Could not activate subscription');
        if (data.subscription) subscriptionData = data.subscription;
        closeSubscriptionCheckout();
        await loadSubscriptions();
        showToast(
            data.renewed ? `${planName} plan renewed successfully.` : (data.message || 'Subscription activated successfully.'),
            'success'
        );
    } catch (err) {
        showToast(err.message || 'Could not activate subscription.', 'error');
    } finally {
        subscriptionRenewing = false;
    }
}

// RENDER & FILTER FUNCTIONS
let searchQuery = '';

function conditionBucket(c) {
    const s = String(c || '').toLowerCase();
    if (s.includes('new')) return 'Like New';
    if (s.includes('good')) return 'Good';
    return 'Fair';
}

function renderBrowsePage() {
    const grid = document.getElementById('browse-grid');
    if (!grid) return;
    const val = id => document.getElementById(id)?.value;
    const category = val('browse-category-filter') || 'All';
    const subcategory = val('browse-subcategory-filter') || 'All';
    const gov = val('f-gov') || 'All';
    const cond = val('f-condition') || 'All';
    const min = parseFloat(val('f-min'));
    const max = parseFloat(val('f-max'));
    const sort = val('f-sort') || 'newest';
    const tokens = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);

    let list = listingsData.filter(i => {
        const hay = [i.title, i.category, i.subcategory, i.keywords, i.gov, i.station, JSON.stringify(i.attributes || {})].join(' ').toLowerCase();
        return (category === 'All' || i.category === category)
            && (subcategory === 'All' || i.subcategory === subcategory)
            && (gov === 'All' || i.gov === gov)
            && (cond === 'All' || conditionBucket(i.condition) === cond)
            && (isNaN(min) || i.price >= min)
            && (isNaN(max) || i.price <= max)
            && tokens.every(t => hay.includes(t));
    });

    if (sort === 'recommended') {
        const rank = new Map(browseRecommendationIds.map((id, index) => [Number(id), index]));
        list = [...list].sort((a, b) => {
            const ai = rank.has(Number(a.id)) ? rank.get(Number(a.id)) : browseRecommendationIds.length + Number(a.id);
            const bi = rank.has(Number(b.id)) ? rank.get(Number(b.id)) : browseRecommendationIds.length + Number(b.id);
            return ai - bi;
        });
    }
    if (sort === 'price_asc') list = [...list].sort((a, b) => a.price - b.price);
    if (sort === 'price_desc') list = [...list].sort((a, b) => b.price - a.price);
    if (sort === 'popular') list = [...list].sort((a, b) => (b.views || 0) - (a.views || 0));

    lastResultCount = list.length;
    const govSel = document.getElementById('gov-selector');
    if (govSel) govSel.value = gov;

    const count = document.getElementById('browse-count');
    if (count) {
        const q = searchQuery.trim();
        count.textContent = `${list.length} ${list.length === 1 ? 'ad' : 'ads'} found` + (q ? ` for "${q}"` : '');
    }

    grid.innerHTML = list.length ? list.map(createListingCardHTML).join('') : `
        <div class="col-span-full py-12 text-center text-slate-400">
            <i class="fa-solid fa-magnifying-glass text-3xl mb-2"></i>
            <p class="font-semibold text-sm text-slate-600">No ads match your search</p>
            <button onclick="resetFilters()" class="mt-3 text-xs font-bold text-sahl-600 underline">Clear filters</button>
        </div>`;
    refreshSearchPanel();
}

function resetFilters() {
    searchQuery = '';
    document.querySelectorAll('input[oninput^="handleGlobalSearch"]').forEach(i => i.value = '');
    ['f-gov', 'f-condition', 'browse-category-filter', 'browse-subcategory-filter'].forEach(id => { const el = document.getElementById(id); if (el) el.value = 'All'; });
    ['f-min', 'f-max'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    const sort = document.getElementById('f-sort');
    if (sort) sort.value = 'recommended';
    renderBrowsePage();
}

function onBrowseCategoryChanged() {
    const categoryName = document.getElementById('browse-category-filter')?.value || 'All';
    const subcategorySelect = document.getElementById('browse-subcategory-filter');
    if (!subcategorySelect) return;
    const category = categoryDefinitions.find(item => item.name === categoryName);
    subcategorySelect.innerHTML = '<option value="All">All Subcategories</option>' +
        (category?.subcategories || []).map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
}

function filterByCategory(cat) {
    const catSelect = document.getElementById('browse-category-filter');
    if (catSelect) catSelect.value = cat;
    navigateTo('browse');
    renderBrowsePage();
}

function filterListingsByGov(gov) {
    const el = document.getElementById('f-gov');
    if (el) el.value = gov;
    if (activeView !== 'browse') navigateTo('browse');
    renderBrowsePage();
}

function handleGlobalSearch(query) {
    searchQuery = query || '';
    if (searchQuery && activeView !== 'browse') navigateTo('browse');
    renderBrowsePage();
}

// SEARCH FILTER DROPDOWN (opens when the search bar is clicked)
let lastResultCount = 0;
const SEARCH_INPUT_SELECTOR = 'input[oninput^="handleGlobalSearch"]';
const QUICK_CATEGORIES = [
    'All',
    'Electronics & Computers',
    'Phones & Tablets',
    'Fashion & Accessories',
    'Home & Furniture',
    'Baby & Kids',
    'Sports & Outdoors',
    'Vehicles & Automotive',
    'Books, Hobbies & Other',
];
const QUICK_GOVS = ['All', 'Cairo', 'Giza', 'Alexandria', 'Faiyum', 'Luxor', 'Sharqia', 'Dakahlia'];
const QUICK_CONDITIONS = ['All', 'Like New', 'Good', 'Fair'];
const QUICK_PRICES = [
    { label: 'Any price', min: '', max: '' },
    { label: 'Under 2,000', min: '', max: '2000' },
    { label: '2,000 – 10,000', min: '2000', max: '10000' },
    { label: '10,000 – 25,000', min: '10000', max: '25000' },
    { label: '25,000+', min: '25000', max: '' }
];
const QUICK_SORTS = [['newest', 'Newest'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['popular', 'Most viewed']];

function filterChip(label, active, onclick) {
    const style = active
        ? 'bg-sahl-600 text-white border-sahl-600'
        : 'bg-white text-slate-600 border-slate-200 hover:border-sahl-600 hover:text-sahl-700';
    return `<button type="button" onclick="${onclick}" class="text-xs font-semibold px-3 py-1.5 rounded-full border transition-colors ${style}">${esc(label)}</button>`;
}

function filterSection(title, chips) {
    return `<div class="mb-4"><p class="text-[10px] font-bold uppercase text-slate-400 mb-2">${title}</p><div class="flex flex-wrap gap-2">${chips}</div></div>`;
}

function buildSearchPanel() {
    const panel = document.getElementById('search-filter-panel');
    if (!panel) return;
    const val = id => document.getElementById(id)?.value ?? '';
    const current = {
        category: val('browse-category-filter') || 'All',
        gov: val('f-gov') || 'All',
        condition: val('f-condition') || 'All'
    };
    const sort = val('f-sort') || 'newest';
    const min = val('f-min');
    const max = val('f-max');
    const pick = (type, list) => list
        .map(v => filterChip(v === 'All' ? 'Any' : v, current[type] === v, `setQuickFilter('${type}','${esc(v)}')`))
        .join('');

    panel.innerHTML = `
        <div class="flex items-center justify-between mb-3">
            <h4 class="font-bold text-sm text-slate-900">Narrow your search</h4>
            <button type="button" onclick="closeSearchPanel()" class="text-slate-400 hover:text-slate-600 text-sm" aria-label="Close filters"><i class="fa-solid fa-xmark"></i></button>
        </div>
        ${filterSection('Category', pick('category', QUICK_CATEGORIES))}
        ${filterSection('Governorate', pick('gov', QUICK_GOVS))}
        ${filterSection('Condition', pick('condition', QUICK_CONDITIONS))}
        ${filterSection('Price (EGP)', QUICK_PRICES.map((p, i) => filterChip(p.label, p.min === min && p.max === max, `setQuickFilter('price',${i})`)).join(''))}
        ${filterSection('Sort by', QUICK_SORTS.map(([v, l]) => filterChip(l, sort === v, `setQuickFilter('sort','${v}')`)).join(''))}
        <div class="flex items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <button type="button" onclick="resetFilters(); buildSearchPanel()" class="text-xs font-bold text-slate-500 hover:text-slate-800">Clear all</button>
            <button type="button" onclick="showSearchResults()" class="bg-sahl-600 hover:bg-sahl-700 text-white text-xs font-bold px-5 py-2.5 rounded-lg shadow">Show ${lastResultCount} ${lastResultCount === 1 ? 'ad' : 'ads'}</button>
        </div>`;
}

function openSearchPanel() {
    const panel = document.getElementById('search-filter-panel');
    if (!panel) return;
    buildSearchPanel();
    panel.classList.remove('hidden');
}

function closeSearchPanel() {
    document.getElementById('search-filter-panel')?.classList.add('hidden');
}

function refreshSearchPanel() {
    const panel = document.getElementById('search-filter-panel');
    if (panel && !panel.classList.contains('hidden')) buildSearchPanel();
}

function showSearchResults() {
    closeSearchPanel();
    if (activeView !== 'browse') navigateTo('browse');
}

function setQuickFilter(type, value) {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    if (type === 'category') set('browse-category-filter', value);
    if (type === 'gov') set('f-gov', value);
    if (type === 'condition') set('f-condition', value);
    if (type === 'sort') set('f-sort', value);
    if (type === 'price') {
        const range = QUICK_PRICES[Number(value)] || QUICK_PRICES[0];
        set('f-min', range.min);
        set('f-max', range.max);
    }
    if (activeView !== 'browse') navigateTo('browse');
    renderBrowsePage();
    buildSearchPanel();
}

function initSearchPanel() {
    document.querySelectorAll(SEARCH_INPUT_SELECTOR).forEach(input => {
        input.addEventListener('focus', openSearchPanel);
        input.addEventListener('click', openSearchPanel);
        input.addEventListener('keydown', e => { if (e.key === 'Enter') showSearchResults(); });
    });
    // Close when clicking anywhere else (composedPath still works after the panel re-renders)
    document.addEventListener('click', e => {
        const panel = document.getElementById('search-filter-panel');
        if (!panel || panel.classList.contains('hidden')) return;
        if (e.composedPath().includes(panel) || e.target.closest(SEARCH_INPUT_SELECTOR)) return;
        closeSearchPanel();
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSearchPanel(); });
}

// COLLABORATIVE FILTERING (talks to /recommendations, /listings/<id>/similar, /events/view)
function getVisitorId() {
    try {
        let id = localStorage.getItem('sahl_vid');
        if (!id) {
            id = 'v_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
            localStorage.setItem('sahl_vid', id);
        }
        return id;
    } catch (e) { return 'v_anonymous'; }
}

// type: 'view' | 'buy_intent' | 'purchase' (a favorite is sent by toggleFavorite)
function authHeaders(extra = {}) {
    return authToken ? { ...extra, Authorization: `Bearer ${authToken}` } : extra;
}

// Called after sign in / sign out: favorites and recommendations belong to whoever is signed in.
function onIdentityChanged() {
    favoriteIds = new Set();
    syncFavoriteButtons();
    recsPainted = false;
    loadFavorites();
    renderRecommended();
    if (activeView === 'favorites') renderFavoritesPage();
}

function trackView(id, type = 'view') {
    fetch(`${API_BASE_URL}/events/interaction`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ listing_id: id, visitor_id: getVisitorId(), type })
    }).then(() => {
        renderRecommended();
        refreshBrowseRecommendations();
    }).catch(() => {});
}

async function refreshBrowseRecommendations() {
    try {
        const res = await fetch(
            `${API_BASE_URL}/recommendations?visitor_id=${encodeURIComponent(getVisitorId())}`,
            { headers: authHeaders() }
        );
        if (!res.ok) return;
        const data = await res.json();
        browseRecommendationIds = ((data && data.listings) || []).map(item => Number(item.id));
        if (activeView === 'browse') renderBrowsePage();
    } catch (e) {}
}

function recsCacheKey() { return 'sahl_recs_cache:' + (currentUser?.email || 'guest'); }
let recsPainted = false;

function recommendedSkeletonHTML(count = 4) {
    return Array.from({ length: count }, () => `
        <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden animate-pulse">
            <div class="h-48 bg-slate-100"></div>
            <div class="p-4 space-y-3">
                <div class="h-3 w-1/3 bg-slate-100 rounded"></div>
                <div class="h-4 w-4/5 bg-slate-100 rounded"></div>
                <div class="h-3 w-1/2 bg-slate-100 rounded"></div>
            </div>
        </div>`).join('');
}

async function recordRecommendationEvent(recommendedId, sourceId = null, eventType = 'view') {
    try {
        await fetch(`${API_BASE_URL}/recommendations/event`, {
            method: 'POST',
            headers: authHeaders({'Content-Type':'application/json'}),
            body: JSON.stringify({
                recommended_listing_id: recommendedId,
                source_listing_id: sourceId,
                event_type: eventType,
                visitor_id: getVisitorId(),
            }),
        });
    } catch (e) {}
}

// Draws the "Recommended for you" section from an API response. Returns false if there is nothing to show.
function paintRecommended(data) {
    const wrap = document.getElementById('recs-wrap');
    const grid = document.getElementById('recs-grid');
    const items = ((data && data.listings) || []).map(normalizeListing);
    if (!items.length) {
        wrap.classList.add('hidden');
        return false;
    }
    grid.innerHTML = items.map(createListingCardHTML).join('');
    grid.querySelectorAll('[data-product-id]').forEach(card => {
        card.addEventListener('click', () => recordRecommendationEvent(Number(card.dataset.productId), null, 'view'));
    });
    // Say which method produced the list. Popular/recent products are NOT personalised, so they are
    // not labelled "Recommended for you".
    const names = (data.based_on || []).slice(0, 2).map(b => b.title).join(' and ');
    const labels = {
        'hybrid':        ['Picked for you', 'Recommended for you', `Hybrid picks: similar to ${names} and liked by shoppers like you`],
        'content-based': ['Picked for you', 'Recommended for you', `Similar to what you looked at: ${names}`],
        'collaborative': ['Picked for you', 'Recommended for you', 'Liked by shoppers with similar taste'],
    };
    const [kicker, title, why] = labels[data.mode] || ['Trending', 'Popular right now', 'Popular and new products on Sahl'];
    document.getElementById('recs-kicker').textContent = kicker;
    document.getElementById('recs-title').textContent = title;
    const reason = document.getElementById('recs-reason');
    if (reason) {
        reason.textContent = why;
        reason.classList.remove('hidden');
    }
    wrap.classList.remove('hidden');
    return true;
}

async function renderRecommended() {
    const wrap = document.getElementById('recs-wrap');
    const grid = document.getElementById('recs-grid');
    if (!wrap || !grid) return;

    // First call on this page: show the last result we saved (instant), or a loading skeleton.
    if (!recsPainted) {
        recsPainted = true;
        let cached = null;
        try { cached = JSON.parse(localStorage.getItem(recsCacheKey())); } catch (e) {}
        if (!(cached && paintRecommended(cached))) {
            grid.innerHTML = recommendedSkeletonHTML();
            wrap.classList.remove('hidden');
        }
    }

    // Then fetch the fresh recommendations and replace whatever is showing.
    try {
        const res = await fetch(`${API_BASE_URL}/recommendations?visitor_id=${encodeURIComponent(getVisitorId())}`, { headers: authHeaders() });
        if (!res.ok) throw new Error('recs failed');
        const data = await res.json();
        paintRecommended(data);
        try { localStorage.setItem(recsCacheKey(), JSON.stringify(data)); } catch (e) {}
    } catch (e) {
        if (grid.querySelector('.animate-pulse')) wrap.classList.add('hidden'); // only a skeleton: hide it
    }
}

function miniCardHTML(item) {
    return `
        <button onclick="openBuyModal(${Number(item.id)})" class="text-left bg-slate-50 hover:bg-white border border-slate-200 hover:border-sahl-600 rounded-xl overflow-hidden transition-all">
            <img src="${esc(item.image)}" alt="" loading="lazy" decoding="async" class="w-full h-16 object-cover" onerror="this.src='https://placehold.co/200x120/f1f5f9/0f172a?text=Sahl'">
            <div class="p-2">
                <p class="text-[10px] font-semibold text-slate-800 line-clamp-2 leading-tight">${esc(item.title)}</p>
                <p class="text-[10px] font-bold text-sahl-700 mt-1">${Number(item.price).toLocaleString()} EGP</p>
            </div>
        </button>`;
}

async function loadSimilar(id) {
    const wrap = document.getElementById('buy-modal-similar-wrap');
    const box = document.getElementById('buy-modal-similar');
    if (!wrap || !box) return;
    wrap.classList.add('hidden');
    try {
        const res = await fetch(`${API_BASE_URL}/listings/${id}/similar?visitor_id=${encodeURIComponent(getVisitorId())}`, { headers: authHeaders() });
        if (!res.ok) return;
        const items = ((await res.json()).listings || []).map(normalizeListing).slice(0, 3);
        if (!items.length || currentSelectedListingForBuy?.id !== id) return;
        box.innerHTML = items.map(miniCardHTML).join('');
        wrap.classList.remove('hidden');
    } catch (e) {}
}

// FAVORITES (heart button). A saved ad is a strong signal for the recommender.
function cardHeartHTML(id) {
    const n = Number(id);
    const fav = favoriteIds.has(n);
    return `<button type="button" data-fav-id="${n}" onclick="event.stopPropagation(); toggleFavorite(${n})" aria-label="Save to favorites" aria-pressed="${fav}" class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-white/90 shadow flex items-center justify-center hover:scale-110 transition-transform"><i class="${fav ? 'fa-solid fa-heart text-rose-500' : 'fa-regular fa-heart text-slate-500'}"></i></button>`;
}

function syncFavoriteButtons() {
    document.querySelectorAll('[data-fav-id]').forEach(btn => {
        const fav = favoriteIds.has(Number(btn.dataset.favId));
        const icon = btn.querySelector('i');
        if (icon) icon.className = fav ? 'fa-solid fa-heart text-rose-500' : 'fa-regular fa-heart text-slate-500';
        const label = btn.querySelector('[data-fav-label]');
        if (label) label.textContent = fav ? 'Saved to favorites' : 'Save to favorites';
        btn.setAttribute('aria-pressed', fav ? 'true' : 'false');
    });
}

async function loadFavorites() {
    if (!authToken) { favoriteIds = new Set(); syncFavoriteButtons(); return; } // guests have no favorites
    try {
        const res = await fetch(`${API_BASE_URL}/favorites`, { headers: authHeaders() });
        if (res.status === 401) { signOut(true); return; }
        if (!res.ok) return;
        favoriteIds = new Set(((await res.json()).ids || []).map(Number));
        syncFavoriteButtons();
        if (activeView === 'favorites') renderFavoritesPage();
    } catch (e) {}
}

async function toggleFavorite(id) {
    id = Number(id);
    if (!currentUser || !authToken) {
        showAuthNotice('Please sign in or create an account to save favorites.');
        showToast('Sign in to save favorites', 'error');
        navigateTo('auth');
        return;
    }
    const wasFavorite = favoriteIds.has(id);
    if (wasFavorite) favoriteIds.delete(id); else favoriteIds.add(id);
    syncFavoriteButtons();
    try {
        const res = await fetch(`${API_BASE_URL}/favorites`, {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ listing_id: id, favorited: !wasFavorite })
        });
        if (res.status === 401) {
            if (wasFavorite) favoriteIds.add(id); else favoriteIds.delete(id);
            syncFavoriteButtons();
            signOut(true);
            showToast('Your session expired. Please sign in again.', 'error');
            navigateTo('auth');
            return;
        }
        if (!res.ok) throw new Error('favorite failed');
    } catch (e) {
        if (wasFavorite) favoriteIds.add(id); else favoriteIds.delete(id);
        syncFavoriteButtons();
        showToast("Couldn't update favorites. Is the server running?", 'error');
        return;
    }
    if (!wasFavorite) {
        recordRecommendationEvent(id, activeListingId, 'favorite');
    }
    showToast(wasFavorite ? 'Removed from favorites' : 'Saved to favorites', 'success');
    if (activeView === 'favorites') renderFavoritesPage();
    renderRecommended();
}

function renderFavoritesPage() {
    const grid = document.getElementById('favorites-grid');
    if (!grid) return;
    if (!currentUser) {
        const c = document.getElementById('favorites-count');
        if (c) c.textContent = '';
        grid.innerHTML = `
            <div class="col-span-full py-12 text-center text-slate-400">
                <i class="fa-regular fa-heart text-3xl mb-2"></i>
                <p class="font-semibold text-sm text-slate-600">Sign in to see your favorites</p>
                <p class="text-xs mt-1">Favorites are saved to your account.</p>
                <button onclick="navigateTo('auth')" class="mt-3 text-xs font-bold text-sahl-600 underline">Sign in</button>
            </div>`;
        return;
    }
    const items = listingsData.filter(i => favoriteIds.has(Number(i.id)));
    const count = document.getElementById('favorites-count');
    if (count) count.textContent = `${items.length} saved ${items.length === 1 ? 'ad' : 'ads'}`;
    grid.innerHTML = items.length ? items.map(createListingCardHTML).join('') : `
        <div class="col-span-full py-12 text-center text-slate-400">
            <i class="fa-regular fa-heart text-3xl mb-2"></i>
            <p class="font-semibold text-sm text-slate-600">No favorites yet</p>
            <p class="text-xs mt-1">Tap the heart on any ad to save it here.</p>
            <button onclick="navigateTo('browse')" class="mt-3 text-xs font-bold text-sahl-600 underline">Browse ads</button>
        </div>`;
}

// LISTING DETAIL PAGE (click an ad to open its own page)
function openListing(id) {
    if (activeView !== 'listing') listingReturnView = activeView;
    location.hash = `listing-${Number(id)}`;
}

function closeListing() {
    navigateTo(listingReturnView && listingReturnView !== 'listing' ? listingReturnView : 'browse');
}

function routeFromHash() {
    const m = location.hash.match(/^#listing-(\d+)$/);
    if (m) {
        showListing(Number(m[1]));
    } else if (activeView === 'listing') {
        closeListing();
    }
}

window.addEventListener('hashchange', routeFromHash);

function listingInfoRow(icon, label, value) {
    return `
        <div class="flex items-center justify-between gap-4 py-3 border-b border-slate-100 text-sm">
            <span class="text-slate-500"><i class="fa-solid ${icon} w-5 text-sahl-600"></i>${label}</span>
            <span class="font-semibold text-slate-800 text-right">${value}</span>
        </div>`;
}

function listingDetailHTML(item) {
    const id = Number(item.id);
    const cond = conditionBucket(item.condition);
    const condStyle = cond === 'Like New' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700';
    const seller = String(item.seller || 'Sahl Seller');
    return `
        <div class="grid lg:grid-cols-12 gap-8 items-start">
            <div class="lg:col-span-5 relative bg-white border border-slate-200 rounded-2xl overflow-hidden">
                <img src="${esc(item.image)}" alt="${esc(item.title)}" class="w-full h-72 sm:h-96 object-cover" onerror="this.src='https://placehold.co/600x450/f1f5f9/0f172a?text=Sahl+Listing'">
                <span class="absolute top-3 left-3 bg-slate-900/80 backdrop-blur-md text-white text-[10px] font-bold px-2.5 py-1 rounded-full">${esc(item.gov)} Gov</span>
            </div>

            <div class="lg:col-span-4">
                <div class="flex flex-wrap items-center gap-2 text-[11px] mb-3">
                    <span class="bg-slate-100 text-slate-600 px-2.5 py-1 rounded font-medium">${esc(item.category)}</span>
                    <span class="${condStyle} px-2.5 py-1 rounded font-bold">${esc(cond)}</span>
                </div>
                <h1 class="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug">${esc(item.title)}</h1>
                <p class="text-xs text-slate-500 mt-2"><i class="fa-solid fa-eye mr-1"></i>${item.views || 1} views${item.date ? ` &bull; Posted ${esc(item.date)}` : ''}</p>

                <div class="mt-5">
                    ${listingInfoRow('fa-tag', 'Category', esc(item.category))}
                    ${listingInfoRow('fa-circle-check', 'Condition', esc(item.condition || cond))}
                    ${listingInfoRow('fa-location-dot', 'Governorate', esc(item.gov))}
                    ${listingInfoRow('fa-store', 'Drop-off station', esc(item.station))}
                    ${listingInfoRow('fa-user', 'Seller', esc(seller))}
                </div>
            </div>

            <aside class="lg:col-span-3 bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4 lg:sticky lg:top-24">
                <div>
                    <span class="text-[10px] text-slate-400 font-bold block uppercase">Price</span>
                    <span class="text-2xl font-extrabold text-sahl-navy">${Number(item.price).toLocaleString()} <span class="text-sm font-normal text-slate-500">EGP</span></span>
                </div>
                <span class="inline-flex items-center gap-1.5 bg-sahl-gold text-slate-900 text-[10px] font-extrabold px-2.5 py-1 rounded-full">
                    <i class="fa-solid fa-shield-halved"></i> Escrow Protected
                </span>
                <button onclick="openBuyModal(${id})" class="w-full bg-sahl-600 hover:bg-sahl-700 text-white font-bold text-sm py-3 rounded-xl shadow-md transition-all flex items-center justify-center gap-2">
                    <i class="fa-solid fa-lock"></i>
                    <span>Buy with Escrow</span>
                </button>
                <button type="button" data-fav-id="${id}" onclick="toggleFavorite(${id})" aria-pressed="${favoriteIds.has(id)}" class="w-full bg-white border border-slate-200 hover:border-sahl-600 text-slate-700 font-semibold text-sm py-2.5 rounded-xl transition-all flex items-center justify-center gap-2">
                    <i class="${favoriteIds.has(id) ? 'fa-solid fa-heart text-rose-500' : 'fa-regular fa-heart text-slate-500'}"></i>
                    <span data-fav-label>${favoriteIds.has(id) ? 'Saved to favorites' : 'Save to favorites'}</span>
                </button>
                <ul class="space-y-2 text-xs text-slate-600">
                    <li><i class="fa-solid fa-check text-sahl-600 mr-1.5"></i>You pay Sahl, not the seller</li>
                    <li><i class="fa-solid fa-check text-sahl-600 mr-1.5"></i>Item is checked at the station</li>
                    <li><i class="fa-solid fa-check text-sahl-600 mr-1.5"></i>Seller is paid after you inspect it</li>
                </ul>
                <div class="flex items-center gap-3 pt-4 border-t border-slate-100">
                    <div class="w-10 h-10 rounded-full bg-sahl-100 text-sahl-700 flex items-center justify-center font-extrabold">${esc(seller.charAt(0).toUpperCase())}</div>
                    <div>
                        <p class="text-sm font-bold text-slate-900">${esc(seller)}</p>
                        <p class="text-[11px] text-slate-500">${esc(item.gov)}</p>
                    </div>
                </div>
            </aside>
        </div>`;
}

function showListing(id) {
    const box = document.getElementById('listing-detail');
    if (!box) return;
    activeListingId = id;
    const item = listingsData.find(i => Number(i.id) === id);
    navigateTo('listing');
    document.getElementById('listing-similar-wrap')?.classList.add('hidden');

    if (!item) {
        document.title = DEFAULT_TITLE;
        box.innerHTML = `
            <div class="py-16 text-center text-slate-400">
                <i class="fa-solid fa-circle-exclamation text-3xl mb-2"></i>
                <p class="font-semibold text-sm text-slate-600">This ad is no longer available</p>
                <button onclick="closeListing()" class="mt-3 text-xs font-bold text-sahl-600 underline">Back to ads</button>
            </div>`;
        return;
    }

    document.title = `${item.title} | Sahl`;
    box.innerHTML = listingDetailHTML(item);
    trackView(item.id);
    loadListingSimilar(id);
}

async function loadListingSimilar(id) {
    const wrap = document.getElementById('listing-similar-wrap');
    const grid = document.getElementById('listing-similar-grid');
    if (!wrap || !grid) return;
    let items = [];
    try {
        const res = await fetch(`${API_BASE_URL}/listings/${id}/similar?visitor_id=${encodeURIComponent(getVisitorId())}`, { headers: authHeaders() });
        if (res.ok) items = ((await res.json()).listings || []).map(normalizeListing);
    } catch (e) {}
    if (!items.length) {
        const cat = listingsData.find(i => Number(i.id) === id)?.category;
        items = listingsData.filter(i => Number(i.id) !== id && i.category === cat).slice(0, 4);
    }
    if (activeListingId !== id || activeView !== 'listing' || !items.length) return;
    grid.innerHTML = items.map(createListingCardHTML).join('');
    grid.querySelectorAll('[data-product-id]').forEach(card => {
        card.addEventListener('click', () => recordRecommendationEvent(Number(card.dataset.productId), id, 'view'));
    });
    wrap.classList.remove('hidden');
}

function createListingCardHTML(item) {
    return `
        <div data-product-id="${Number(item.id)}" class="bg-white rounded-2xl border border-slate-200 overflow-hidden hover:shadow-xl transition-all duration-300 flex flex-col justify-between group">
            <div onclick="openListing(${Number(item.id)})" class="cursor-pointer">
                <div class="relative h-48 overflow-hidden bg-slate-100">
                    <img src="${esc(item.image)}" alt="${esc(item.title)}" loading="lazy" decoding="async" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" onerror="this.src='https://placehold.co/400x300/f1f5f9/0f172a?text=Sahl+Listing'">
                    <span class="absolute top-3 left-3 bg-slate-900/80 backdrop-blur-md text-white text-[10px] font-bold px-2.5 py-1 rounded-full">
                        ${esc(item.gov)} Gov
                    </span>
                    <span class="absolute top-3 right-3 bg-sahl-gold text-slate-900 text-[10px] font-extrabold px-2 py-1 rounded-full shadow">
                        Escrow Protected
                    </span>
                    ${cardHeartHTML(item.id)}
                </div>
                <div class="p-4 space-y-2">
                    <div class="flex items-center justify-between text-[11px] text-slate-500">
                        <span class="bg-slate-100 px-2 py-0.5 rounded font-medium">${esc(item.category)}</span>
                        <span><i class="fa-solid fa-eye mr-1"></i>${item.views || 1} views</span>
                    </div>
                    <h3 class="font-bold text-slate-900 text-sm line-clamp-2 leading-snug group-hover:text-sahl-600 transition-colors">${esc(item.title)}</h3>
                    <p class="text-xs text-slate-500"><i class="fa-solid fa-store text-sahl-600 mr-1"></i>${esc(item.station)}</p>
                </div>
            </div>
            <div class="p-4 pt-0 border-t border-slate-100 mt-2 flex items-center justify-between">
                <div>
                    <span class="text-[10px] text-slate-400 font-bold block uppercase">Price</span>
                    <span class="text-base font-extrabold text-sahl-navy">${Number(item.price).toLocaleString()} <span class="text-xs font-normal text-slate-500">EGP</span></span>
                </div>
                <button onclick="openBuyModal(${item.id})" class="bg-sahl-600 hover:bg-sahl-700 text-white font-bold text-xs px-3.5 py-2 rounded-lg shadow transition-all flex items-center gap-1.5">
                    <i class="fa-solid fa-shield-halved text-sahl-gold"></i>
                    <span>Buy Escrow</span>
                </button>
            </div>
        </div>
    `;
}

// AUTHENTICATION LOGIC
async function handleAuthSubmit(e, mode = 'signin') {
    e.preventDefault();
    authMode = mode;
    const isSignUp = mode === 'signup';
    const errorId = isSignUp ? 'signup-error' : 'auth-error';
    const errorEl = document.getElementById(errorId);
    if (errorEl) errorEl.classList.add('hidden');

    const email = document.getElementById(isSignUp ? 'signup-identity' : 'auth-identity').value.trim().toLowerCase();
    const password = document.getElementById(isSignUp ? 'signup-password' : 'auth-password').value;
    const name = (document.getElementById('auth-fullname')?.value || '').trim();
    const governorate = document.getElementById('auth-gov')?.value || 'Cairo';

    const showFormError = msg => {
        if (errorEl) {
            errorEl.innerText = msg;
            errorEl.classList.remove('hidden');
        }
    };

    if (!/^\S+@\S+\.\S+$/.test(email)) return showFormError('Please enter a valid email address.');
    if (isSignUp && !name) return showFormError('Please enter your full name.');
    if (isSignUp && password.length < 8) return showFormError('Password must be at least 8 characters.');
    if (!password) return showFormError('Please enter your password.');

    const btn = document.getElementById(isSignUp ? 'signup-submit-btn' : 'auth-submit-btn');
    const idleLabel = isSignUp ? 'Create Account' : 'Sign In';
    btn.disabled = true;
    btn.innerText = 'Please wait...';

    try {
        const response = await fetch(`${API_BASE_URL}/auth/${isSignUp ? 'signup' : 'login'}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(isSignUp ? { name, email, password, governorate } : { email, password })
        });
        const data = await response.json().catch(() => ({}));

        // Only a real success from the server signs the user in. Never fall back to a fake session.
        if (!response.ok || !data.success || !data.token || !data.user) {
            showFormError(data.message || 'Something went wrong. Please try again.');
            return;
        }

        authToken = data.token;
        currentUser = data.user;
        saveSession();
        updateUserUI();
        onIdentityChanged();
        document.getElementById(isSignUp ? 'signup-password' : 'auth-password').value = '';
        hideAuthNotice();
        showToast(isSignUp ? `Welcome to Sahl, ${currentUser.name}!` : `Signed in as ${currentUser.name}`, 'success');

        if (pendingPostAdIntent) {
            pendingPostAdIntent = false;
            navigateTo('home');
            openPostAdModal();
        } else {
            navigateTo('home');
        }
    } catch (err) {
        showFormError("Can't reach the server. Make sure the backend is running on port 5000.");
    } finally {
        btn.disabled = false;
        btn.innerText = idleLabel;
    }
}

function filterStationsByGov(gov) {
    let filtered = stationsData;
    if (gov !== 'All') {
        filtered = stationsData.filter(s => s.gov === gov);
    }
    renderStationsList(filtered);
}

function renderStationsList(list) {
    const grid = document.getElementById('stations-grid');
    const countLabel = document.getElementById('station-count');
    if (countLabel) countLabel.innerText = list.length;

    if (!grid) return;

    if (list.length === 0) {
        grid.innerHTML = `
            <div class="col-span-full py-8 text-center text-slate-400">
                <i class="fa-solid fa-building-circle-exclamation text-3xl mb-2"></i>
                <p class="font-semibold text-xs">No station partner listed in selected governorate yet.</p>
            </div>
        `;
        return;
    }

    grid.innerHTML = list.map(st => `
        <div class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm hover:border-sahl-600 transition-all space-y-3">
            <div class="flex items-start justify-between">
                <div>
                    <span class="bg-sahl-100 text-sahl-800 text-[10px] font-extrabold px-2 py-0.5 rounded-full">${esc(st.gov)} Governorate</span>
                    <h3 class="font-bold text-slate-900 text-sm mt-1">${esc(st.name)}</h3>
                </div>
                <span class="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2 py-0.5 rounded-full">${esc(st.status)}</span>
            </div>

            <p class="text-xs text-slate-500 leading-relaxed"><i class="fa-solid fa-map-pin text-sahl-600 mr-1"></i>${esc(st.address)}</p>

            <div class="border-t border-slate-100 pt-3 space-y-1.5 text-[11px] text-slate-600">
                <div class="flex items-center justify-between">
                    <span><i class="fa-regular fa-clock mr-1 text-slate-400"></i> Hours:</span>
                    <span class="font-semibold text-slate-800">${esc(st.hours)}</span>
                </div>
                <div class="flex items-center justify-between">
                    <span><i class="fa-solid fa-cubes mr-1 text-slate-400"></i> Locker Capacity:</span>
                    <span class="font-semibold text-sahl-700">${esc(st.capacity)}</span>
                </div>
                <div class="flex items-center justify-between">
                    <span><i class="fa-solid fa-phone mr-1 text-slate-400"></i> Contact:</span>
                    <span class="font-mono text-slate-700">${esc(st.phone)}</span>
                </div>
            </div>
        </div>
    `).join('');
}

// TRACKING SIMULATOR LOGIC
function setTrackingSample(code) {
    const input = document.getElementById('tracking-input');
    if (input) input.value = code;
    performTrackingSearch();
}

async function performTrackingSearch() {
    const code = document.getElementById('tracking-input')?.value.trim().toUpperCase();
    const box = document.getElementById('tracking-result-box');
    if (!code || !box) return;

    let record = null;
    try {
        const response = await fetch(`${API_BASE_URL}/track/${code}`);
        if (response.ok) {
            record = normalizeParcel((await response.json()).parcel);
        } else {
            record = getFallbackTrackingData()[code];
        }
    } catch (e) {
        record = getFallbackTrackingData()[code];
    }

    if (!record) {
        showToast(`Tracking code "${code}" not found. Try SAHL-1001.`, 'error');
        box.classList.add('hidden');
        return;
    }

    box.classList.remove('hidden');
    document.getElementById('track-id-disp').innerText = code;
    document.getElementById('track-item-name').innerText = record.item;
    document.getElementById('track-price-disp').innerText = record.price;
    document.getElementById('track-status-pill').innerText = record.status;

    const stepsContainer = document.getElementById('tracking-timeline-steps');
    stepsContainer.innerHTML = record.steps.map(step => `
        <div class="relative pl-2">
            <div class="absolute -left-[31px] top-0 w-4 h-4 rounded-full ${step.done ? 'bg-sahl-600 ring-4 ring-sahl-100' : 'bg-slate-300'} border-2 border-white"></div>
            <span class="text-[10px] font-bold ${step.done ? 'text-sahl-700' : 'text-slate-400'} uppercase">${esc(step.time)}</span>
            <h5 class="font-bold text-xs text-slate-800 mt-0.5">${esc(step.title)}</h5>
            <p class="text-[11px] text-slate-500 mt-0.5">${esc(step.desc)}</p>
        </div>
    `).join('');

    showToast(`Tracking loaded for parcel ${code}`, 'success');
}

// GOVERNORATES: Egypt has 27. Every dropdown is filled from this one list.
const GOVERNORATES = [
    ['Cairo', 'القاهرة'], ['Giza', 'الجيزة'], ['Alexandria', 'الإسكندرية'], ['Qalyubia', 'القليوبية'],
    ['Port Said', 'بورسعيد'], ['Suez', 'السويس'], ['Dakahlia', 'الدقهلية'], ['Sharqia', 'الشرقية'],
    ['Gharbia', 'الغربية'], ['Monufia', 'المنوفية'], ['Beheira', 'البحيرة'], ['Kafr El Sheikh', 'كفر الشيخ'],
    ['Damietta', 'دمياط'], ['Ismailia', 'الإسماعيلية'], ['Faiyum', 'الفيوم'], ['Beni Suef', 'بني سويف'],
    ['Minya', 'المنيا'], ['Assiut', 'أسيوط'], ['Sohag', 'سوهاج'], ['Qena', 'قنا'],
    ['Luxor', 'الأقصر'], ['Aswan', 'أسوان'], ['Red Sea', 'البحر الأحمر'], ['New Valley', 'الوادي الجديد'],
    ['Matrouh', 'مطروح'], ['North Sinai', 'شمال سيناء'], ['South Sinai', 'جنوب سيناء'],
];

function fillGovernorateSelects() {
    // id of the dropdown -> label of its "everything" option (null = no such option)
    const selects = { 'station-gov-filter': 'All 27 Governorates', 'f-gov': 'All', 'auth-gov': null, 'post-gov': null, 'buy-gov': null };
    Object.entries(selects).forEach(([id, allLabel]) => {
        const el = document.getElementById(id);
        if (!el) return;
        const keep = el.value;
        el.innerHTML = (allLabel ? `<option value="All">${esc(allLabel)}</option>` : '') +
            GOVERNORATES.map(([name, ar]) => `<option value="${esc(name)}">${esc(name)} (${esc(ar)})</option>`).join('');
        if ([...el.options].some(o => o.value === keep)) el.value = keep;
    });
}

// BUY & ESCROW MODAL LOGIC (pickup governorate -> station -> simulated payment)
const egp = n => Number(n || 0).toLocaleString();
let buyQuoteKey = '';

function openBuyModal(itemId) {
    if (!currentUser) {
        showAuthNotice("Please sign in or create an account to buy with escrow.");
        showToast("Account required to buy", "error");
        navigateTo('auth');
        return;
    }
    const item = listingsData.find(i => i.id === itemId);
    if (!item) return;

    currentSelectedListingForBuy = item;
    trackView(item.id, 'buy_intent');
    loadSimilar(item.id);
    document.getElementById('buy-modal-title').textContent = item.title;
    document.getElementById('buy-modal-seller').textContent = `Seller: ${item.seller} • Item is in ${item.gov}`;

    const govSelect = document.getElementById('buy-gov');
    const mine = currentUser.governorate;
    govSelect.value = GOVERNORATES.some(([name]) => name === mine) ? mine : item.gov;   // default: the buyer's own governorate
    renderBuyStations();
    document.querySelector('input[name="buy-payment"][value="Card"]').checked = true;
    const button = document.getElementById('buy-confirm-btn');
    button.disabled = false;
    button.querySelector('span').textContent = 'Pay & place order';
    document.getElementById('buy-modal').classList.remove('hidden');
}

function renderBuyStations() {
    const gov = document.getElementById('buy-gov').value;
    const select = document.getElementById('buy-modal-station-select');
    const here = stationsData.filter(s => s.gov === gov && s.id);
    select.innerHTML = here.length
        ? here.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')
        : '<option value="">No station here yet</option>';
    refreshBuyQuote();
}

async function refreshBuyQuote() {
    const item = currentSelectedListingForBuy;
    const stationId = document.getElementById('buy-modal-station-select').value;
    const set = (id, text) => { document.getElementById(id).textContent = text; };
    if (!item || !stationId) {
        ['buy-modal-price', 'buy-modal-shipfee', 'buy-modal-escrowfee', 'buy-modal-total'].forEach(id => set(id, '—'));
        return;
    }
    const key = buyQuoteKey = `${item.id}:${stationId}`;
    try {
        const response = await fetch(`${API_BASE_URL}/orders/quote?listing_id=${item.id}&station_id=${encodeURIComponent(stationId)}`);
        const data = await response.json().catch(() => ({}));
        if (key !== buyQuoteKey) return;   // the buyer already picked another station
        if (!response.ok) throw new Error(data.message || 'Could not price this order');
        const q = data.quote;
        set('buy-modal-price', `${egp(q.item_price)} EGP`);
        set('buy-modal-shipfee', `${egp(q.shipping_fee)} EGP`);
        set('buy-modal-escrowfee', `${egp(q.escrow_fee)} EGP`);
        set('buy-modal-total', `${egp(q.total)} EGP`);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function closeBuyModal() {
    document.getElementById('buy-modal').classList.add('hidden');
}

async function confirmEscrowPurchase() {
    const item = currentSelectedListingForBuy;
    if (!item) return;
    const stationId = document.getElementById('buy-modal-station-select').value;
    if (!stationId) { showToast('Choose a pickup station first.', 'error'); return; }
    const method = document.querySelector('input[name="buy-payment"]:checked')?.value || 'Card';
    const button = document.getElementById('buy-confirm-btn');
    button.disabled = true;
    button.querySelector('span').textContent = `Processing ${method} payment...`;
    await new Promise(resolve => setTimeout(resolve, 1200));   // the simulated payment gateway "thinking"
    try {
        const response = await fetch(`${API_BASE_URL}/orders`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', ...authHeaders()},
            body: JSON.stringify({ listing_id: item.id, payment_method: method, station_id: stationId }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Could not create order');
        trackView(item.id, 'purchase');
        recordRecommendationEvent(item.id, activeListingId, 'purchase');
        closeBuyModal();
        showToast(`Payment successful (${data.order.payment_reference}). Order #${data.order.id} placed.`, 'success');
        fetchListings();   // the item is sold now, so it leaves the marketplace
        navigateTo('my-orders');
    } catch (err) {
        showToast(err.message || 'Could not create order.', 'error');
        button.disabled = false;
        button.querySelector('span').textContent = 'Pay & place order';
    }
}

// MY ORDERS (buyer and seller) - one card per order with its progress and the buttons that fit its status
const ORDER_STEPS = ['Placed', 'Confirmed', 'Shipped', 'At station', 'Completed'];
const ORDER_STEP_AT = { Pending: 0, Confirmed: 1, Processing: 1, Shipped: 2, Delivered: 3, Completed: 4 };
const ORDER_BADGE = {
    Pending: 'bg-amber-100 text-amber-700', Confirmed: 'bg-sky-100 text-sky-700', Processing: 'bg-sky-100 text-sky-700',
    Shipped: 'bg-indigo-100 text-indigo-700', Delivered: 'bg-teal-100 text-teal-700',
    Completed: 'bg-green-100 text-green-700', Cancelled: 'bg-rose-100 text-rose-700',
};
const ORDER_BUTTONS = {
    confirm: ['Confirm order', 'bg-sahl-600 text-white hover:bg-sahl-700'],
    ship: ['I dropped it at the station', 'bg-sahl-600 text-white hover:bg-sahl-700'],
    receive: ['I received it - release payment', 'bg-sahl-600 text-white hover:bg-sahl-700'],
    cancel: ['Cancel order', 'border border-rose-200 text-rose-600 hover:bg-rose-50'],
};
let ordersTab = 'buying';
let myOrdersData = { buying: [], selling: [] };

function orderHint(o, buying) {
    const station = o.pickup_station || 'the pickup station';
    const hints = {
        Pending: buying ? 'Waiting for the seller to confirm your order.' : 'New order! Confirm it to get started.',
        Confirmed: buying ? 'The seller confirmed. Waiting for them to drop the parcel at a station.' : 'Drop the parcel at your nearest Sahl station, then press the button.',
        Processing: 'The order is being prepared.',
        Shipped: buying ? `On its way to ${station}.` : `On its way to the buyer's station (${station}).`,
        Delivered: buying ? `Your parcel is waiting at ${station}. Inspect it, then release the payment.` : 'The parcel is at the buyer\'s station. You are paid when the buyer confirms.',
        Completed: buying ? 'All done. The payment was released to the seller.' : `All done. ${egp(o.item_price)} EGP was released to you.`,
        Cancelled: buying ? 'Cancelled. Your payment was refunded.' : 'Cancelled. The item is back on sale.',
    };
    return hints[o.order_status] || '';
}

function orderStepper(status) {
    if (status === 'Cancelled') return '<p class="mt-4 text-xs font-bold text-rose-600"><i class="fa-solid fa-rotate-left"></i> Cancelled - refunded</p>';
    const at = ORDER_STEP_AT[status] ?? 0;
    return `<ol class="flex gap-1 mt-4">${ORDER_STEPS.map((label, i) => `
        <li class="flex-1 text-center">
            <div class="h-1.5 rounded-full ${i <= at ? 'bg-sahl-600' : 'bg-slate-200'}"></div>
            <span class="block mt-1 text-[10px] ${i <= at ? 'font-bold text-sahl-700' : 'text-slate-400'}">${label}</span>
        </li>`).join('')}</ol>`;
}

function renderMyOrders() {
    const box = document.getElementById('my-orders-list');
    if (!box) return;
    ['buying', 'selling'].forEach(tab => {
        const button = document.getElementById(`orders-tab-${tab}`);
        if (!button) return;
        const on = tab === ordersTab;
        button.className = `px-4 py-2 rounded-full text-xs font-bold border transition-colors ${on ? 'bg-sahl-600 text-white border-sahl-600' : 'bg-white text-slate-600 border-slate-200 hover:border-sahl-600'}`;
        button.textContent = `${tab === 'buying' ? "I'm buying" : "I'm selling"} (${myOrdersData[tab].length})`;
    });
    const buying = ordersTab === 'buying';
    const list = myOrdersData[ordersTab];
    if (!list.length) {
        box.innerHTML = `<p class="text-center text-slate-500 py-12">${buying ? 'You have not bought anything yet.' : 'Nobody has bought your items yet.'}</p>`;
        return;
    }
    box.innerHTML = list.map(o => `
        <article class="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5">
            <div class="flex items-start gap-4">
                <img src="${esc(o.image || '')}" alt="" class="w-20 h-20 rounded-xl object-cover bg-slate-100 shrink-0" onerror="this.style.visibility='hidden'">
                <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                        <h3 class="font-bold text-slate-900 truncate">${esc(o.product_name)}</h3>
                        <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${ORDER_BADGE[o.order_status] || 'bg-slate-100 text-slate-600'}">${esc(o.order_status)}</span>
                    </div>
                    <p class="text-xs text-slate-500 mt-0.5">Order #${Number(o.id)} • ${esc(o.date)} • ${buying ? 'Seller' : 'Buyer'}: ${esc((buying ? o.seller_name || o.seller_email : o.buyer_name || o.buyer_email) || '—')}</p>
                    <p class="text-xs text-slate-500 mt-0.5"><i class="fa-solid fa-location-dot"></i> ${esc(o.pickup_station || '—')}${o.pickup_governorate ? ` (${esc(o.pickup_governorate)})` : ''}</p>
                </div>
                <div class="text-right shrink-0">
                    <p class="text-sahl-700 font-extrabold">${egp(buying ? o.total_price : o.item_price)} EGP</p>
                    <p class="text-[10px] text-slate-400">${buying ? esc(o.payment_method) : 'you receive'}</p>
                </div>
            </div>
            ${orderStepper(o.order_status)}
            <p class="text-xs text-slate-600 mt-3">${esc(orderHint(o, buying))}</p>
            <p class="text-[11px] text-slate-400 mt-1">Item ${egp(o.item_price)} + shipping ${egp(o.shipping_fee)} + escrow fee ${egp(o.escrow_fee)}${o.payment_reference ? ` • Payment ${esc(o.payment_reference)}` : ''} • Escrow: ${esc(o.escrow_status)}</p>
            <div class="flex flex-wrap gap-2 mt-4">
                ${(o.actions || []).map(a => `<button onclick="orderAction(${Number(o.id)}, '${a}')" class="px-3.5 py-2 rounded-lg text-xs font-bold ${ORDER_BUTTONS[a][1]}">${ORDER_BUTTONS[a][0]}</button>`).join('')}
                ${o.tracking_code ? `<button onclick="trackOrder('${esc(o.tracking_code)}')" class="px-3.5 py-2 rounded-lg text-xs font-bold border border-slate-200 text-slate-700 hover:border-sahl-600"><i class="fa-solid fa-truck-fast"></i> Track ${esc(o.tracking_code)}</button>` : ''}
            </div>
        </article>`).join('');
}

async function loadMyOrders() {
    const box = document.getElementById('my-orders-list');
    if (!box) return;
    if (!authToken) {
        box.innerHTML = '<p class="text-center text-slate-500 py-12">Sign in to see your orders.</p>';
        return;
    }
    try {
        const response = await fetch(`${API_BASE_URL}/orders`, { headers: authHeaders() });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Could not load orders');
        myOrdersData = { buying: data.buying || [], selling: data.selling || [] };
        renderMyOrders();
    } catch (err) {
        box.innerHTML = `<p class="text-center text-rose-600 py-12">${esc(err.message)}</p>`;
    }
}

function setOrdersTab(tab) {
    ordersTab = tab;
    renderMyOrders();
}

async function orderAction(orderId, action) {
    if (action === 'cancel' && !confirm('Cancel this order? The buyer is refunded and the item goes back on sale.')) return;
    try {
        const response = await fetch(`${API_BASE_URL}/orders/${orderId}/${action}`, { method: 'POST', headers: authHeaders() });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Could not update the order');
        showToast(`Order #${orderId} is now ${data.status}.`, 'success');
        if (action === 'cancel') fetchListings();   // the item is back on sale
        await loadMyOrders();
    } catch (err) {
        showToast(err.message, 'error');
        loadMyOrders();
    }
}

function trackOrder(code) {
    navigateTo('stations');
    const input = document.getElementById('tracking-input');
    if (input) input.value = code;
    performTrackingSearch();
}

// TOAST NOTIFICATIONS
function showToast(msg, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    const bgColor = type === 'success' ? 'bg-sahl-navy border-sahl-500' : 'bg-slate-900 border-rose-500';

    toast.className = `${bgColor} text-white text-xs px-4 py-3 rounded-xl shadow-xl border border-l-4 flex items-center gap-3 w-full transform transition-all duration-300 pointer-events-auto opacity-0 -translate-y-2`;
    toast.innerHTML = `
        <i class="fa-solid ${type === 'success' ? 'fa-circle-check text-sahl-gold' : 'fa-circle-exclamation text-rose-400'} text-base"></i>
        <span class="font-medium">${esc(msg)}</span>
    `;

    container.appendChild(toast);
    setTimeout(() => toast.classList.remove('opacity-0', '-translate-y-2'), 10);
    setTimeout(() => {
        toast.classList.add('opacity-0', '-translate-y-2');
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}

// STATIC FALLBACK DATA GENERATORS
function getFallbackListings() {
    return [
        {
            id: 101,
            title: "Apple iPhone 13 Pro (128GB) - Sierra Blue",
            category: "Mobile Phones",
            price: 21500,
            condition: "Like New",
            gov: "Cairo",
            station: "Nasr City Station #04",
            seller: "Omar Hassan",
            image: "https://images.unsplash.com/photo-1632661674596-df8be070a5c5?w=500&auto=format&fit=crop&q=60",
            views: 142,
            verified: true
        },
        {
            id: 102,
            title: "Sony PlayStation 5 Console + 2 Controllers",
            category: "Electronics",
            price: 24000,
            condition: "Like New",
            gov: "Alexandria",
            station: "Smouha Station #01",
            seller: "Mahmoud Zaki",
            image: "https://images.unsplash.com/photo-1606813907291-d86efa9b94db?w=500&auto=format&fit=crop&q=60",
            views: 289,
            verified: true
        },
        {
            id: 103,
            title: "Dell XPS 15 Laptop (Core i7, 16GB RAM, 512GB SSD)",
            category: "Electronics",
            price: 32000,
            condition: "Good Condition",
            gov: "Giza",
            station: "Dokki Hub #02",
            seller: "Nour El-Din",
            image: "https://images.unsplash.com/photo-1593642632823-8f785ba67e45?w=500&auto=format&fit=crop&q=60",
            views: 95,
            verified: true
        },
        {
            id: 104,
            title: "Chicco Lightweight Baby Stroller - Foldable",
            category: "Baby Items",
            price: 2800,
            condition: "Good Condition",
            gov: "Faiyum",
            station: "Faiyum Central #01",
            seller: "Sarah Ahmed",
            image: "https://images.unsplash.com/photo-1591154669695-5f2a8d20c089?w=500&auto=format&fit=crop&q=60",
            views: 54,
            verified: true
        },
        {
            id: 105,
            title: "IKEA Modern Dining Table + 4 Chairs Set",
            category: "Home & Furniture",
            price: 6500,
            condition: "Like New",
            gov: "Sharqia",
            station: "Zagazig Station #01",
            seller: "Khaled Mostafa",
            image: "https://images.unsplash.com/photo-1617806118233-18e1de247200?w=500&auto=format&fit=crop&q=60",
            views: 110,
            verified: true
        },
        {
            id: 106,
            title: "Nike Air Jordan 1 Retro High - Size 43",
            category: "Fashion",
            price: 3400,
            condition: "Like New",
            gov: "Luxor",
            station: "Luxor Hub #01",
            seller: "Youssef Ibrahim",
            image: "https://images.unsplash.com/photo-1584735935682-2f2b69dff9d2?w=500&auto=format&fit=crop&q=60",
            views: 78,
            verified: true
        }
    ];
}

function getFallbackStations() {
    return [
        {
            name: "Nasr City Central Station Hub",
            gov: "Cairo",
            address: "45 Abbas El Akkad St, Ground Floor",
            hours: "09:00 AM - 11:00 PM (7 Days)",
            capacity: "High Capacity (300+ parcels)",
            status: "Operational",
            phone: "+20 100 123 4567"
        },
        {
            name: "Dokki Station Branch",
            gov: "Giza",
            address: "12 El Tahrir Street, Dokki",
            hours: "10:00 AM - 10:00 PM (Mon-Sat)",
            capacity: "Medium Capacity (150 parcels)",
            status: "Operational",
            phone: "+20 100 234 5678"
        },
        {
            name: "Smouha Hub Station",
            gov: "Alexandria",
            address: "Victor Emanuel Square, Smouha",
            hours: "09:30 AM - 10:30 PM (7 Days)",
            capacity: "High Capacity (250 parcels)",
            status: "Operational",
            phone: "+20 103 345 6789"
        },
        {
            name: "Faiyum City Center Partner Station",
            gov: "Faiyum",
            address: "El Bosta Street, Near Faiyum Post Office",
            hours: "10:00 AM - 09:00 PM",
            capacity: "Normal Capacity (100 parcels)",
            status: "Operational",
            phone: "+20 104 456 7890"
        },
        {
            name: "Luxor Station Drop-Off",
            gov: "Luxor",
            address: "Al Mahatta Street, Opposite Train Station",
            hours: "09:00 AM - 09:00 PM",
            capacity: "Normal Capacity (80 parcels)",
            status: "Operational",
            phone: "+20 105 567 8901"
        },
        {
            name: "Zagazig University Hub",
            gov: "Sharqia",
            address: "Al Galaa Street, Zagazig",
            hours: "09:00 AM - 10:00 PM",
            capacity: "High Capacity",
            status: "Operational",
            phone: "+20 106 678 9012"
        }
    ];
}

function getFallbackTrackingData() {
    return {
        "SAHL-1001": {
            item: "iPhone 13 Pro (128GB)",
            price: "21,500 EGP",
            status: "In Transit",
            steps: [
                { time: "Today, 10:15 AM", title: "Dropped off at Nasr City Station", desc: "Inspection completed & tamper-evident bag sealed.", done: true },
                { time: "Today, 02:30 PM", title: "Escrow Payment Locked", desc: "Buyer deposit of 21,500 EGP secured.", done: true },
                { time: "Today, 05:00 PM", title: "Dispatched via Regional Courier", desc: "En route to Smouha Alex Station Hub.", done: true },
                { time: "Expected Tomorrow", title: "Ready for Pickup at Alex Station", desc: "Buyer notification pending.", done: false }
            ]
        },
        "SAHL-1002": {
            item: "Sony PlayStation 5 Console",
            price: "24,000 EGP",
            status: "Ready for Pickup",
            steps: [
                { time: "Yesterday, 11:00 AM", title: "Dropped off at Smouha Station", desc: "Hardware check passed.", done: true },
                { time: "Yesterday, 01:20 PM", title: "Escrow Locked", desc: "Funds held in safe Sahl Escrow.", done: true },
                { time: "Today, 09:00 AM", title: "Arrived at Destination Station", desc: "Dokki Hub #02 Giza.", done: true },
                { time: "Today, 09:15 AM", title: "Ready for Buyer Inspection", desc: "SMS code sent to buyer.", done: true }
            ]
        },
        "SAHL-1003": {
            item: "Dell XPS 15 Laptop",
            price: "32,000 EGP",
            status: "Completed",
            steps: [
                { time: "Oct 28, 09:00 AM", title: "Dropped off at Station", desc: "Checked & weighed.", done: true },
                { time: "Oct 28, 04:00 PM", title: "Arrived at Station", desc: "Transferred successfully.", done: true },
                { time: "Oct 29, 02:00 PM", title: "Inspected & Collected by Buyer", desc: "Buyer verified laptop condition.", done: true },
                { time: "Oct 29, 02:05 PM", title: "Escrow Released to Seller", desc: "32,000 EGP paid to seller bank account.", done: true }
            ]
        }
    };
}