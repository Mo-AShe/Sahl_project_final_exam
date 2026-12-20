const ADMIN_TOKEN_KEY = 'sahl_admin_token';
const token = localStorage.getItem(ADMIN_TOKEN_KEY);
const content = document.getElementById('admin-content');
const errorBox = document.getElementById('admin-dashboard-error');

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
}

function adminHeaders(extra = {}) {
    return {Authorization: `Bearer ${token}`, ...extra};
}

async function adminRequest(path, options = {}) {
    const response = await fetch(path, options);
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
        localStorage.removeItem(ADMIN_TOKEN_KEY);
        window.location.href = '/admin/login';
        throw new Error('Unauthorized');
    }
    if (!response.ok) throw new Error(data.message || 'Request failed');
    return data;
}

function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
}

function clearError() {
    errorBox.classList.add('hidden');
    errorBox.textContent = '';
}

function loading(message = 'Loading...') {
    content.innerHTML = `<div class="bg-white border border-slate-200 rounded-2xl p-10 text-center text-slate-500">${esc(message)}</div>`;
}

function empty(message) {
    return `<div class="bg-white border border-slate-200 rounded-2xl p-10 text-center text-slate-500">${esc(message)}</div>`;
}

function table(headers, rows) {
    return `
        <div class="bg-white border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
            <table class="w-full text-sm">
                <thead class="bg-slate-50 text-slate-500">
                    <tr>${headers.map(header => `<th class="text-left px-4 py-3 font-bold whitespace-nowrap">${esc(header)}</th>`).join('')}</tr>
                </thead>
                <tbody class="divide-y divide-slate-100">${rows}</tbody>
            </table>
        </div>
    `;
}

function badge(text, type = 'slate') {
    const colors = {
        green: 'bg-emerald-50 text-emerald-700',
        red: 'bg-rose-50 text-rose-700',
        amber: 'bg-amber-50 text-amber-700',
        blue: 'bg-sky-50 text-sky-700',
        slate: 'bg-slate-100 text-slate-700',
    };
    return `<span class="inline-flex px-2 py-1 rounded-full text-[11px] font-bold ${colors[type] || colors.slate}">${esc(text)}</span>`;
}

function toggleAdminSidebar() {
    document.getElementById('admin-sidebar').classList.toggle('-translate-x-full');
}

function navigateAdmin(page) {
    const path = page === 'dashboard' ? '/admin/dashboard' : `/admin/${page}`;
    history.pushState({}, '', path);
    loadAdminPage();
    if (window.innerWidth < 1024) {
        document.getElementById('admin-sidebar').classList.add('-translate-x-full');
    }
}

async function adminLogout() {
    await fetch('/api/admin/logout', {
        method: 'POST',
        headers: adminHeaders(),
    }).catch(() => {});
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    window.location.href = '/admin/login';
}

async function loadAdminDashboard() {
    loading();
    const data = await adminRequest('/api/admin/dashboard', {headers: adminHeaders()});
    document.getElementById('sidebar-admin-name').textContent = data.admin.username;
    document.getElementById('admin-profile-name').textContent = data.admin.username;
    const stats = data.stats;
    const cards = [
        ['Registered Users', stats.users, 'fa-users'],
        ['Sellers', stats.sellers, 'fa-store'],
        ['Buyers', stats.buyers, 'fa-user'],
        ['Products', stats.products, 'fa-box'],
        ['Active Listings', stats.active_listings, 'fa-circle-check'],
        ['Orders', stats.orders, 'fa-bag-shopping'],
        ['Pending Orders', stats.pending_orders, 'fa-clock'],
        ['Subscription Revenue', `${Number(stats.subscription_revenue).toLocaleString()} EGP`, 'fa-coins'],
    ];
    content.innerHTML = `
        <div class="grid sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6">
            ${cards.map(([label, value, icon]) => `
                <article class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
                    <div class="flex items-center justify-between">
                        <p class="text-xs font-bold uppercase text-slate-500">${esc(label)}</p>
                        <i class="fa-solid ${icon} text-sahl-600"></i>
                    </div>
                    <p class="text-2xl font-black text-slate-900 mt-3">${esc(value)}</p>
                </article>
            `).join('')}
        </div>
        <div class="grid lg:grid-cols-2 gap-5 mb-6">
            <article class="bg-white border border-slate-200 rounded-2xl p-5">
                <h3 class="font-bold text-slate-900 mb-4">Recent Orders</h3>
                ${data.recent_activity.orders.length ? table(['Order','Buyer','Status'], data.recent_activity.orders.map(order =>
                    `<tr><td class="px-4 py-3">#${order.id}</td><td class="px-4 py-3">${esc(order.buyer_email)}</td><td class="px-4 py-3">${badge(order.order_status, order.order_status === 'Pending' ? 'amber' : 'green')}</td></tr>`
                )) : empty('No recent orders')}
            </article>
            <article class="bg-white border border-slate-200 rounded-2xl p-5">
                <h3 class="font-bold text-slate-900 mb-4">Recent Activity</h3>
                <div class="space-y-3 text-xs">
                    ${data.recent_activity.users.slice(0, 3).map(row => `<p><b class="text-slate-900">${esc(row.name)}</b> registered <span class="text-slate-400">${esc(row.date)}</span></p>`).join('')}
                    ${data.recent_activity.products.slice(0, 3).map(row => `<p><b class="text-slate-900">${esc(row.title)}</b> was published <span class="text-slate-400">${esc(row.date)}</span></p>`).join('')}
                    ${data.recent_activity.subscriptions.slice(0, 3).map(row => `<p><b class="text-slate-900">${esc(row.user_email)}</b> upgraded to ${esc(row.plan_name)}</p>`).join('')}
                </div>
            </article>
        </div>
    `;
}

async function loadUsers() {
    loading();
    const data = await adminRequest(`/api/admin/users?search=&role=All&status=All`, {headers: adminHeaders()});
    content.innerHTML = `
        <div class="bg-white border border-slate-200 rounded-2xl p-4 mb-5 grid md:grid-cols-3 gap-3">
            <input id="user-search" placeholder="Search name or email" oninput="refreshUsers()" class="text-sm border border-slate-200 rounded-lg px-3 py-2">
            <select id="user-role" onchange="refreshUsers()" class="text-sm border border-slate-200 rounded-lg px-3 py-2"><option>All</option><option>Buyer</option><option>Seller</option><option>Admin</option></select>
            <select id="user-status" onchange="refreshUsers()" class="text-sm border border-slate-200 rounded-lg px-3 py-2"><option>All</option><option>Active</option><option>Inactive</option></select>
        </div>
        <div id="users-table"></div>
    `;
    window.__adminUsers = data.users;
    renderUsers(data.users);
    const viewedEmail = new URLSearchParams(window.location.search).get('view');
    if (viewedEmail) {
        await viewUser(viewedEmail);
    }
}

function backToUsers() {
    history.pushState({}, '', '/admin/users');
    clearError();
    loadUsers();
}

function renderUsers(users) {
    window.__adminUsers = users;
    const rows = users.length ? users.map((user, index) => `
        <tr>
            <td class="px-4 py-3 text-slate-500">${esc(user.email)}</td>
            <td class="px-4 py-3 font-bold text-slate-900">${esc(user.name)}</td>
            <td class="px-4 py-3">${esc(user.email)}</td>
            <td class="px-4 py-3">${badge(user.role, user.role === 'admin' ? 'blue' : 'slate')}</td>
            <td class="px-4 py-3">${esc(user.registration_date)}</td>
            <td class="px-4 py-3">${badge(user.is_active ? 'Active' : 'Inactive', user.is_active ? 'green' : 'red')}</td>
            <td class="px-4 py-3">
                <button type="button" onclick="viewUserByIndex(${index})" class="text-xs font-bold text-sahl-700 mr-3">View</button>
                <button type="button" onclick="toggleUser('${esc(user.email)}',${!user.is_active})" class="text-xs font-bold ${user.is_active ? 'text-rose-600' : 'text-emerald-600'}">${user.is_active ? 'Deactivate' : 'Activate'}</button>
            </td>
        </tr>
    `).join('') : `<tr><td colspan="7">${empty('No users found').replace(/<div[^>]*>/,'').replace(/<\/div>/,'')}</td></tr>`;
    document.getElementById('users-table').innerHTML = table(['User ID','Full Name','Email','Role','Registered','Status','Actions'], rows);
}

async function refreshUsers() {
    const search = document.getElementById('user-search')?.value || '';
    const role = document.getElementById('user-role')?.value || 'All';
    const status = document.getElementById('user-status')?.value || 'All';
    const data = await adminRequest(`/api/admin/users?search=${encodeURIComponent(search)}&role=${encodeURIComponent(role)}&status=${encodeURIComponent(status)}`, {headers: adminHeaders()});
    renderUsers(data.users);
}

async function toggleUser(email, isActive) {
    if (!confirm(`${isActive ? 'Activate' : 'Deactivate'} ${email}?`)) return;
    await adminRequest(`/api/admin/users/${encodeURIComponent(email)}`, {
        method: 'PUT',
        headers: adminHeaders({'Content-Type':'application/json'}),
        body: JSON.stringify({is_active:isActive}),
    });
    await refreshUsers();
}

async function viewUserByIndex(index) {
    const user = window.__adminUsers?.[index];
    if (!user || !user.email) {
        showError('This user could not be selected.');
        return;
    }
    await viewUser(user.email);
}

async function viewUser(email) {
    loading();
    clearError();
    history.replaceState({}, '', `/admin/users?view=${encodeURIComponent(email)}`);
    let details = {user: {name: 'Unavailable', role: 'unknown'}};
    let recommendations = {
        profile: {
            user_id: email,
            total_viewed: 0,
            total_favorites: 0,
            total_purchased: 0,
            categories: [],
            subcategories: [],
            brands: [],
            keywords: [],
        },
        content: {explanation: 'No content profile is available for this user.'},
        collaborative: {available: false, similar_user_count: 0, message: 'Not enough interaction data for collaborative recommendations.'},
        hybrid: {content_weight: 50, collaborative_weight: 50, mode: 'cold-start', cold_start: true},
        recommendations: [],
        history: [],
    };
    const results = await Promise.allSettled([
        adminRequest(`/api/admin/users/${encodeURIComponent(email)}/details`, {headers: adminHeaders()}),
        adminRequest(`/api/admin/users/${encodeURIComponent(email)}/recommendations`, {headers: adminHeaders()}),
    ]);
    if (results[0].status === 'fulfilled') details = results[0].value;
    if (results[1].status === 'fulfilled') recommendations = results[1].value;
    const unavailable = details?.user?.name === 'Deleted or unavailable';
    if (unavailable) {
        clearError();
        history.replaceState({}, '', '/admin/users');
        await loadUsers();
        return;
    }
    const profile = recommendations.profile || {};
    const hybrid = recommendations.hybrid || {};
    const recs = Array.isArray(recommendations.recommendations) ? recommendations.recommendations : [];
    const interactionHistory = Array.isArray(recommendations.history) ? recommendations.history : [];
    profile.total_viewed = Number(profile.total_viewed || 0);
    profile.total_favorites = Number(profile.total_favorites || 0);
    profile.total_purchased = Number(profile.total_purchased || 0);
    profile.categories = Array.isArray(profile.categories) ? profile.categories : [];
    profile.subcategories = Array.isArray(profile.subcategories) ? profile.subcategories : [];
    profile.brands = Array.isArray(profile.brands) ? profile.brands : [];
    profile.keywords = Array.isArray(profile.keywords) ? profile.keywords : [];
    profile.contributing_products = Array.isArray(profile.contributing_products) ? profile.contributing_products : [];
    details.user = details.user && typeof details.user === 'object'
        ? details.user
        : {name: 'Unavailable', role: 'unknown'};
    const contentDetails = recommendations.content || {};
    const collaborativeDetails = recommendations.collaborative || {};
    const parameters = recommendations.parameters || {};
    hybrid.content_weight = Number(hybrid.content_weight || 50);
    hybrid.collaborative_weight = Number(hybrid.collaborative_weight || 50);
    hybrid.mode = String(hybrid.mode || 'cold-start');
    const account = details.user || {};
    const detailProducts = Array.isArray(details.products) ? details.products : [];
    const detailOrders = Array.isArray(details.orders) ? details.orders : [];
    content.innerHTML = `
        <button type="button" onclick="backToUsers()" class="text-xs font-bold text-sahl-700 mb-5"><i class="fa-solid fa-arrow-left mr-1"></i>Back to Users</button>
        <div class="bg-white border border-slate-200 rounded-2xl p-5 mb-5">
            <div class="flex flex-wrap justify-between gap-4">
                <div><p class="text-xs text-slate-500">User ID</p><h2 class="text-lg font-extrabold text-slate-900">${esc(profile.user_id)}</h2><p class="text-xs text-slate-500">${esc(details.user.name)} • ${esc(details.user.role)}</p></div>
                <div class="grid grid-cols-3 gap-3">
                    ${[['Viewed',profile.total_viewed],['Favorites',profile.total_favorites],['Purchased',profile.total_purchased]].map(([label,value])=>`<div class="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-center"><p class="text-xl font-black text-slate-900">${value}</p><p class="text-[10px] font-bold text-slate-500">${label}</p></div>`).join('')}
                </div>
            </div>
        </div>

        <section class="mb-5">
            <h3 class="font-extrabold text-slate-900 mb-3">User Information</h3>
            <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                ${[
                    ['Full Name', account.name || 'Unknown'],
                    ['Email', account.email || profile.user_id || 'Unknown'],
                    ['Phone', account.phone || 'Not provided'],
                    ['Governorate', account.governorate || 'Not provided'],
                    ['Role', account.role || 'Unknown'],
                    ['Status', account.is_active === false ? 'Inactive' : 'Active'],
                    ['Registered', account.registration_date || 'Unknown'],
                    ['Products / Orders', `${detailProducts.length} / ${detailOrders.length}`],
                ].map(([label,value]) => `
                    <article class="bg-white border border-slate-200 rounded-2xl p-4">
                        <p class="text-[11px] font-bold text-slate-500">${esc(label)}</p>
                        <p class="text-sm font-black text-slate-900 mt-2 break-words">${esc(value)}</p>
                    </article>
                `).join('')}
            </div>
        </section>

        <section class="mb-5">
            <h3 class="font-extrabold text-slate-900 mb-3">User Behavior &amp; Recommendation Parameters</h3>
            <div class="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
                ${[
                    ['View Weight', parameters.view_weight ?? 1],
                    ['Favorite Weight', parameters.favorite_weight ?? 2],
                    ['Purchase Weight', parameters.purchase_weight ?? 3],
                    ['Recommendation Mode', parameters.mode ?? 'Popular / Recent'],
                    ['Similar Users Found', collaborativeDetails.similar_user_count ?? 0],
                    ['Products Interacted With', parameters.interacted_products ?? 0],
                    ['Category / Brand / Keyword', `${parameters.content_category_weight ?? 50}% / ${parameters.content_brand_weight ?? 30}% / ${parameters.content_keyword_weight ?? 20}%`],
                    ['Dynamic Weights', `Content ${hybrid.content_weight}% / Collaborative ${hybrid.collaborative_weight}%`],
                ].map(([label,value]) => `
                    <article class="bg-white border border-slate-200 rounded-2xl p-4">
                        <p class="text-[11px] font-bold text-slate-500">${esc(label)}</p>
                        <p class="text-lg font-black text-slate-900 mt-2">${esc(value)}</p>
                    </article>
                `).join('')}
            </div>
            <div class="mt-4 bg-slate-50 border border-slate-200 rounded-2xl p-4 text-xs text-slate-600">
                <b class="text-slate-900">Behavior summary:</b>
                ${profile.total_viewed} views, ${profile.total_favorites} favorites, and ${profile.total_purchased} purchases.
                ${profile.categories.length ? ` Preferred categories: ${esc(profile.categories.map(x => x.name).join(', '))}.` : ' No preference category has been learned yet.'}
            </div>
        </section>

        <section class="mb-5">
            <h3 class="font-extrabold text-slate-900 mb-3">Recommendation System Details</h3>
            <div class="grid lg:grid-cols-3 gap-5">
                <article class="bg-white border border-slate-200 rounded-2xl p-5">
                    <h4 class="font-bold text-slate-900 mb-3">Content-Based Profile</h4>
                    <p class="text-xs text-slate-600 mb-3">${esc(contentDetails.explanation || 'No content profile is available yet.')}</p>
                    <div class="space-y-2 text-xs">
                        <p><b>Categories:</b> ${esc(profile.categories.map(x=>x.name).join(', ') || 'None')}</p>
                        <p><b>Subcategories:</b> ${esc(profile.subcategories.map(x=>x.name).join(', ') || 'None')}</p>
                        <p><b>Brands:</b> ${esc(profile.brands.map(x=>x.name).join(', ') || 'None')}</p>
                        <p><b>Keywords:</b> ${esc(profile.keywords.map(x=>x.name).join(', ') || 'None')}</p>
                        <p><b>Contributing Products:</b> ${esc(profile.contributing_products.map(x=>`${x.title} (${x.weight})`).join(', ') || 'None')}</p>
                    </div>
                </article>
                <article class="bg-white border border-slate-200 rounded-2xl p-5">
                    <h4 class="font-bold text-slate-900 mb-3">Collaborative Filtering</h4>
                    ${collaborativeDetails.available
                        ? `<p class="text-xs text-slate-600">${Number(collaborativeDetails.similar_user_count || 0)} similar users identified across ${Number(collaborativeDetails.shared_interaction_product_count || 0)} interacted products.</p>`
                        : `<p class="text-xs text-amber-700 bg-amber-50 rounded-lg p-3">${esc(collaborativeDetails.message || 'Not enough interaction data for collaborative recommendations.')}</p>`}
                </article>
                <article class="bg-white border border-slate-200 rounded-2xl p-5">
                    <h4 class="font-bold text-slate-900 mb-3">Hybrid Recommendation</h4>
                    <p class="text-xs text-slate-600">Content weight: <b>${hybrid.content_weight}%</b></p>
                    <p class="text-xs text-slate-600">Collaborative weight: <b>${hybrid.collaborative_weight}%</b></p>
                    <p class="text-xs text-slate-600 mt-3">${esc(hybrid.explanation || 'Dynamic weights are applied to content and collaborative scores.')}</p>
                    <p class="text-xs text-slate-500 mt-2">Formula: Hybrid Score = (Content Weight × Content Score) + (Collaborative Weight × Collaborative Score)</p>
                    ${hybrid.cold_start ? `<p class="text-xs text-slate-500 mt-3">The system is using Content-Based Filtering or fallback recommendations instead of normal hybrid scoring.</p>` : ''}
                </article>
            </div>
        </section>

        <section class="mb-5">
            <h3 class="font-extrabold text-slate-900 mb-3">Recommended Products</h3>
            ${recs.length ? table(
                ['Image','Product','Category','Content Score','Collaborative Score','Final Score'],
                recs.map(row=>`
                    <tr>
                        <td class="px-4 py-3">${row.image ? `<img src="${esc(row.image)}" alt="" class="w-14 h-14 object-cover rounded-lg">` : '—'}</td>
                        <td class="px-4 py-3 font-bold text-slate-900">${esc(row.title)}</td>
                        <td class="px-4 py-3">${esc(row.category)}</td>
                        <td class="px-4 py-3">${row.content_score ?? '—'}</td>
                        <td class="px-4 py-3">${row.collaborative_score ?? '—'}</td>
                        <td class="px-4 py-3 font-bold">${row.hybrid_score ?? '—'}</td>
                    </tr>
                `).join('')
            ) : empty('No personalized recommendations yet (new user, or not enough activity). Popular products shown to shoppers are not listed here.')}
        </section>

        <section>
            <h3 class="font-extrabold text-slate-900 mb-3">User Interaction History</h3>
            ${interactionHistory.length ? table(
                ['Product','Interaction','Date','Interest Weight'],
                interactionHistory.map(row=>`
                    <tr>
                        <td class="px-4 py-3 font-bold text-slate-900">${esc(row.title)}</td>
                        <td class="px-4 py-3">${badge(row.type,row.type==='Purchase'?'green':row.type==='Favorite'?'blue':'slate')}</td>
                        <td class="px-4 py-3">${esc(row.date)}</td>
                        <td class="px-4 py-3">${row.weight}</td>
                    </tr>
                `).join('')
            ) : empty('No view, favorite, or purchase history is available')}
        </section>
    `;
}

async function loadProducts() {
    loading();
    const data = await adminRequest('/api/admin/products', {headers: adminHeaders()});
    content.innerHTML = `
        <div class="bg-white border border-slate-200 rounded-2xl p-4 mb-5 grid md:grid-cols-3 gap-3">
            <input id="product-search" placeholder="Search product or seller" oninput="refreshProducts()" class="text-sm border border-slate-200 rounded-lg px-3 py-2">
            <input id="product-category" placeholder="Category" oninput="refreshProducts()" class="text-sm border border-slate-200 rounded-lg px-3 py-2">
            <select id="product-status" onchange="refreshProducts()" class="text-sm border border-slate-200 rounded-lg px-3 py-2"><option>All</option><option>Active</option><option>Pending</option><option>Rejected</option><option>Removed</option><option>Inactive</option></select>
        </div>
        <div id="products-table"></div>
    `;
    window.__adminProducts = data.products;
    renderProducts(data.products);
}

function renderProducts(products) {
    const rows = products.length ? products.map(product => `
        <tr>
            <td class="px-4 py-3">${product.image ? `<img src="${esc(product.image)}" alt="" class="w-14 h-14 object-cover rounded-lg">` : '—'}</td>
            <td class="px-4 py-3 font-bold text-slate-900">${esc(product.title)}</td>
            <td class="px-4 py-3">${esc(product.seller)}</td>
            <td class="px-4 py-3">${esc(product.category)}</td>
            <td class="px-4 py-3">${Number(product.price).toLocaleString()} EGP</td>
            <td class="px-4 py-3">${esc(product.condition)}</td>
            <td class="px-4 py-3">${esc(product.publication_date)}</td>
            <td class="px-4 py-3">${badge(product.status, product.status === 'Active' ? 'green' : product.status === 'Rejected' || product.status === 'Removed' ? 'red' : 'amber')}</td>
            <td class="px-4 py-3">
                <select onchange="changeProductStatus(${product.id},this.value)" class="text-xs border border-slate-200 rounded-lg px-2 py-1">
                    ${['Active','Pending','Inactive','Rejected','Removed'].map(status => `<option ${status === product.status ? 'selected' : ''}>${status}</option>`).join('')}
                </select>
            </td>
        </tr>
    `).join('') : `<tr><td colspan="9">${empty('No products found')}</td></tr>`;
    document.getElementById('products-table').innerHTML = table(['Image','Product','Seller','Category','Price','Condition','Published','Status','Actions'], rows);
}

async function refreshProducts() {
    const search = document.getElementById('product-search')?.value || '';
    const category = document.getElementById('product-category')?.value || 'All';
    const status = document.getElementById('product-status')?.value || 'All';
    const data = await adminRequest(`/api/admin/products?search=${encodeURIComponent(search)}&category=${encodeURIComponent(category || 'All')}&status=${encodeURIComponent(status)}`, {headers: adminHeaders()});
    renderProducts(data.products);
}

async function changeProductStatus(id, status) {
    let reason = '';
    if (status === 'Rejected' || status === 'Removed') {
        reason = prompt('Reason for rejection/removal:') || '';
        if (!reason) return;
    }
    await adminRequest(`/api/admin/products/${id}`, {
        method: 'PUT',
        headers: adminHeaders({'Content-Type':'application/json'}),
        body: JSON.stringify({status, reason}),
    });
    await refreshProducts();
}

async function loadOrders() {
    loading();
    const data = await adminRequest('/api/admin/orders', {headers: adminHeaders()});
    content.innerHTML = `
        <div class="bg-white border border-slate-200 rounded-2xl p-4 mb-5 grid md:grid-cols-2 gap-3">
            <input id="order-search" placeholder="Search order, buyer or product" oninput="refreshOrders()" class="text-sm border border-slate-200 rounded-lg px-3 py-2">
            <select id="order-status" onchange="refreshOrders()" class="text-sm border border-slate-200 rounded-lg px-3 py-2"><option>All</option><option>Pending</option><option>Confirmed</option><option>Shipped</option><option>Delivered</option><option>Completed</option><option>Cancelled</option></select>
        </div>
        <div id="orders-table"></div>
    `;
    renderOrders(data.orders);
}

function renderOrders(orders) {
    const rows = orders.length ? orders.map(order => `
        <tr>
            <td class="px-4 py-3 font-bold">#${order.id}</td>
            <td class="px-4 py-3">${esc(order.buyer_name)}</td>
            <td class="px-4 py-3">${esc(order.seller_name || '—')}</td>
            <td class="px-4 py-3">${esc(order.product_name)}</td>
            <td class="px-4 py-3">${Number(order.total_price).toLocaleString()} EGP</td>
            <td class="px-4 py-3">${esc(order.payment_method)}</td>
            <td class="px-4 py-3">${badge(order.payment_status, order.payment_status === 'Successful' || order.payment_status === 'Collected' ? 'green' : 'amber')}</td>
            <td class="px-4 py-3">
                <select onchange="changeOrderStatus(${order.id},this.value)" class="text-xs border border-slate-200 rounded-lg px-2 py-1">
                    ${['Pending','Confirmed','Shipped','Delivered','Completed','Cancelled'].map(status => `<option ${status === order.order_status ? 'selected' : ''}>${status}</option>`).join('')}
                </select>
            </td>
            <td class="px-4 py-3">${esc(order.pickup_station || '—')}</td>
            <td class="px-4 py-3">${badge(order.escrow_status || 'Held', order.escrow_status === 'Released' ? 'green' : (order.escrow_status === 'Refunded' ? 'amber' : 'blue'))}</td>
            <td class="px-4 py-3">${esc(order.date)}</td>
        </tr>
    `).join('') : `<tr><td colspan="11">${empty('No orders found')}</td></tr>`;
    document.getElementById('orders-table').innerHTML = table(['Order','Buyer','Seller','Products','Total','Payment','Payment Status','Order Status','Pickup','Escrow','Date'], rows);
}

async function refreshOrders() {
    const search = document.getElementById('order-search')?.value || '';
    const status = document.getElementById('order-status')?.value || 'All';
    const data = await adminRequest(`/api/admin/orders?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}`, {headers: adminHeaders()});
    renderOrders(data.orders);
}

async function changeOrderStatus(id, status) {
    try {
        await adminRequest(`/api/admin/orders/${id}`, {
            method:'PUT',
            headers:adminHeaders({'Content-Type':'application/json'}),
            body:JSON.stringify({order_status:status}),
        });
    } catch (e) {
        alert(e.message || 'Could not change the status.');
    }
    await refreshOrders();
}

async function loadSubscriptions() {
    loading();
    const data = await adminRequest('/api/admin/subscriptions', {headers: adminHeaders()});
    const planRows = data.plans.length ? data.plans.map(plan => `
        <tr>
            <td class="px-4 py-3 font-bold text-slate-900">${esc(plan.name)}</td>
            <td class="px-4 py-3">${Number(plan.price).toLocaleString()} EGP</td>
            <td class="px-4 py-3">${plan.duration_days} days</td>
            <td class="px-4 py-3">${plan.subscriber_count}</td>
            <td class="px-4 py-3">${badge(plan.is_active ? 'Active' : 'Inactive', plan.is_active ? 'green' : 'red')}</td>
            <td class="px-4 py-3">
                <button onclick="editSubscriptionPlan('${esc(plan.name)}',${plan.price},${plan.duration_days})" class="text-xs font-bold text-sahl-700 mr-3">Edit</button>
                <button onclick="toggleSubscriptionPlan('${esc(plan.name)}',${!plan.is_active})" class="text-xs font-bold ${plan.is_active ? 'text-rose-600':'text-emerald-600'}">${plan.is_active?'Deactivate':'Activate'}</button>
            </td>
        </tr>
    `).join('') : `<tr><td colspan="6">${empty('No plans found')}</td></tr>`;
    content.innerHTML = `
        ${table(['Plan','Price','Duration','Subscribers','Status','Actions'], planRows)}
        <div class="grid lg:grid-cols-2 gap-5 mt-5">
            <article class="bg-white border border-slate-200 rounded-2xl p-5">
                <h3 class="font-bold text-slate-900 mb-4">Subscribers</h3>
                ${data.subscribers.length ? data.subscribers.map(row => `<p class="text-xs border-b border-slate-100 py-2"><b>${esc(row.name || row.user_email)}</b> — ${esc(row.plan_name)}</p>`).join('') : '<p class="text-xs text-slate-500">No subscribers</p>'}
            </article>
            <article class="bg-white border border-slate-200 rounded-2xl p-5">
                <h3 class="font-bold text-slate-900 mb-4">Payment History</h3>
                ${data.history.length ? data.history.map(row => `<p class="text-xs border-b border-slate-100 py-2">${esc(row.user_email)} — ${Number(row.amount).toLocaleString()} EGP — ${esc(row.payment_status)}</p>`).join('') : '<p class="text-xs text-slate-500">No simulated payments</p>'}
            </article>
        </div>
    `;
}

async function editSubscriptionPlan(name, price, duration) {
    const nextPrice = prompt(`Price for ${name} in EGP:`, price);
    if (nextPrice === null) return;
    const nextDuration = prompt(`Duration for ${name} in days:`, duration);
    if (nextDuration === null) return;
    await adminRequest(`/api/admin/subscriptions/${encodeURIComponent(name)}`, {
        method:'PUT',
        headers:adminHeaders({'Content-Type':'application/json'}),
        body:JSON.stringify({price:Number(nextPrice),duration_days:Number(nextDuration)}),
    });
    await loadSubscriptions();
}

async function toggleSubscriptionPlan(name, isActive) {
    await adminRequest(`/api/admin/subscriptions/${encodeURIComponent(name)}`, {
        method:'PUT',
        headers:adminHeaders({'Content-Type':'application/json'}),
        body:JSON.stringify({is_active:isActive}),
    });
    await loadSubscriptions();
}

async function loadTransactions() {
    loading();
    const data = await adminRequest('/api/admin/transactions', {headers: adminHeaders()});
    content.innerHTML = `
        <div class="bg-white border border-slate-200 rounded-2xl p-4 mb-5 grid md:grid-cols-2 gap-3">
            <input id="transaction-search" placeholder="Search transaction, user or order" oninput="refreshTransactions()" class="text-sm border border-slate-200 rounded-lg px-3 py-2">
            <select id="transaction-status" onchange="refreshTransactions()" class="text-sm border border-slate-200 rounded-lg px-3 py-2"><option>All</option><option>Successful</option><option>Pending</option><option>Failed</option><option>Collected</option></select>
        </div>
        <div id="transactions-table"></div>
    `;
    renderTransactions(data.transactions);
}

function renderTransactions(rows) {
    const body = rows.length ? rows.map(row => `
        <tr>
            <td class="px-4 py-3 font-bold">TX-${row.id}</td>
            <td class="px-4 py-3">${esc(row.user_email || '—')}</td>
            <td class="px-4 py-3">${row.related_order_id ? `Order #${row.related_order_id}` : esc(row.transaction_type)}</td>
            <td class="px-4 py-3">${esc(row.payment_method)}</td>
            <td class="px-4 py-3">${Number(row.amount).toLocaleString()} EGP</td>
            <td class="px-4 py-3">${esc(row.date)}</td>
            <td class="px-4 py-3">${badge(row.payment_status, row.payment_status === 'Successful' || row.payment_status === 'Collected' ? 'green' : row.payment_status === 'Failed' ? 'red' : 'amber')}</td>
        </tr>
    `).join('') : `<tr><td colspan="7">${empty('No simulated transactions')}</td></tr>`;
    document.getElementById('transactions-table').innerHTML = table(['Transaction','User','Related','Method','Amount','Date','Status'], body);
}

async function refreshTransactions() {
    const search = document.getElementById('transaction-search')?.value || '';
    const status = document.getElementById('transaction-status')?.value || 'All';
    const data = await adminRequest(`/api/admin/transactions?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}`, {headers:adminHeaders()});
    renderTransactions(data.transactions);
}

async function loadCategories() {
    loading();
    const data = await adminRequest('/api/admin/categories', {headers:adminHeaders()});
    content.innerHTML = `
        <div class="flex justify-end mb-4">
            <button onclick="addCategory()" class="bg-sahl-600 hover:bg-sahl-700 text-black text-xs font-bold px-4 py-2.5 rounded-lg">Add Category</button>
        </div>
        <div id="categories-table"></div>
    `;
    renderCategories(data.categories);
}

function renderCategories(categories) {
    const rows = categories.length ? categories.map(category => `
        <tr>
            <td class="px-4 py-3"><i class="fa-solid ${esc(category.icon)} text-sahl-600"></i></td>
            <td class="px-4 py-3 font-bold text-slate-900">${esc(category.name)}</td>
            <td class="px-4 py-3">${category.subcategory_count}</td>
            <td class="px-4 py-3">${badge(category.is_active?'Active':'Inactive',category.is_active?'green':'red')}</td>
            <td class="px-4 py-3">
                <button onclick="editCategory(${category.id},'${esc(category.name)}','${esc(category.icon)}')" class="text-xs font-bold text-sahl-700 mr-3">Edit</button>
                <button onclick="toggleCategory(${category.id},${!category.is_active})" class="text-xs font-bold ${category.is_active?'text-rose-600':'text-emerald-600'} mr-3">${category.is_active?'Deactivate':'Activate'}</button>
                <button onclick="manageSubcategories(${category.id},'${esc(category.name)}')" class="text-xs font-bold text-sky-700">Subcategories</button>
            </td>
        </tr>
    `).join('') : `<tr><td colspan="5">${empty('No categories found')}</td></tr>`;
    document.getElementById('categories-table').innerHTML = table(['Icon','Category','Subcategories','Status','Actions'],rows);
}

async function addCategory() {
    const name = prompt('New category name:');
    if (!name) return;
    await adminRequest('/api/admin/categories',{
        method:'POST',
        headers:adminHeaders({'Content-Type':'application/json'}),
        body:JSON.stringify({name,icon:'fa-tags'}),
    });
    await loadCategories();
}

async function editCategory(id,name,icon) {
    const nextName = prompt('Category name:',name);
    if (nextName === null) return;
    await adminRequest(`/api/admin/categories/${id}`,{
        method:'PUT',
        headers:adminHeaders({'Content-Type':'application/json'}),
        body:JSON.stringify({name:nextName,icon}),
    });
    await loadCategories();
}

async function toggleCategory(id,isActive) {
    await adminRequest(`/api/admin/categories/${id}`,{
        method:'PUT',
        headers:adminHeaders({'Content-Type':'application/json'}),
        body:JSON.stringify({is_active:isActive}),
    });
    await loadCategories();
}

async function manageSubcategories(categoryId,name) {
    const data = await adminRequest(`/api/admin/categories/${categoryId}/subcategories`,{headers:adminHeaders()});
    const list = data.subcategories.map(row => `${row.name}${row.is_active?'':' (Inactive)'}`).join('\n');
    const action = prompt(`${name} subcategories:\n${list || 'No subcategories'}\nEnter a new subcategory name, or leave blank to close:`);
    if (action && action.trim()) {
        await adminRequest(`/api/admin/categories/${categoryId}/subcategories`,{
            method:'POST',
            headers:adminHeaders({'Content-Type':'application/json'}),
            body:JSON.stringify({name:action.trim()}),
        });
        await loadCategories();
    }
}

function barChart(items, labelKey='name', valueKey='count') {
    const max = Math.max(1,...items.map(item=>Number(item[valueKey]||0)));
    return items.length ? items.map(item => `
        <div class="mb-3">
            <div class="flex justify-between text-xs mb-1"><span class="font-bold text-slate-700">${esc(item[labelKey])}</span><span>${item[valueKey]}</span></div>
            <div class="h-2.5 bg-slate-100 rounded-full overflow-hidden"><div class="h-full bg-sahl-600 rounded-full" style="width:${Math.round(Number(item[valueKey])/max*100)}%"></div></div>
        </div>
    `).join('') : empty('No data');
}

async function loadReports() {
    loading();
    const data = await adminRequest('/api/admin/reports',{headers:adminHeaders()});
    content.innerHTML = `
        <div class="grid sm:grid-cols-3 gap-4 mb-5">
            ${[['Users',data.totals.users],['Products',data.totals.products],['Orders',data.totals.orders]].map(([label,value])=>`
                <article class="bg-white border border-slate-200 rounded-2xl p-5"><p class="text-xs font-bold uppercase text-slate-500">${label}</p><p class="text-3xl font-black text-slate-900 mt-2">${value}</p></article>
            `).join('')}
        </div>
        <div class="grid lg:grid-cols-2 gap-5">
            <article class="bg-white border border-slate-200 rounded-2xl p-5"><h3 class="font-bold text-slate-900 mb-4">Products by Category</h3>${barChart(data.products_by_category,'category','count')}</article>
            <article class="bg-white border border-slate-200 rounded-2xl p-5"><h3 class="font-bold text-slate-900 mb-4">Orders by Status</h3>${barChart(data.orders_by_status,'status','count')}</article>
            <article class="bg-white border border-slate-200 rounded-2xl p-5"><h3 class="font-bold text-slate-900 mb-4">Subscription Distribution</h3>${barChart(data.plan_distribution,'name','count')}</article>
            <article class="bg-white border border-slate-200 rounded-2xl p-5"><h3 class="font-bold text-slate-900 mb-4">Most Popular Products</h3>${data.popular_products.length?data.popular_products.map(row=>`<p class="text-xs border-b border-slate-100 py-2"><b>${esc(row.title)}</b> — ${row.views} views</p>`).join(''):empty('No products')}</article>
        </div>
    `;
}

async function loadAdminPage() {
    clearError();
    if (!token) {
        window.location.href='/admin/login';
        return;
    }
    const path = window.location.pathname;
    let page = 'dashboard';
    if (path.includes('/admin/users')) page='users';
    else if (path.includes('/admin/products')) page='products';
    else if (path.includes('/admin/orders')) page='orders';
    else if (path.includes('/admin/subscriptions')) page='subscriptions';
    else if (path.includes('/admin/transactions')) page='transactions';
    else if (path.includes('/admin/categories')) page='categories';
    else if (path.includes('/admin/reports')) page='reports';
    document.querySelectorAll('.admin-nav').forEach(button => button.classList.toggle('bg-slate-800',button.dataset.page===page));
    document.getElementById('admin-page-title').textContent = page.charAt(0).toUpperCase()+page.slice(1);
    try {
        if (page==='dashboard') await loadAdminDashboard();
        else if (page==='users') await loadUsers();
        else if (page==='products') await loadProducts();
        else if (page==='orders') await loadOrders();
        else if (page==='subscriptions') await loadSubscriptions();
        else if (page==='transactions') await loadTransactions();
        else if (page==='categories') await loadCategories();
        else if (page==='reports') await loadReports();
    } catch (err) {
        showError(err.message || 'Unable to load admin data.');
    }
}

window.addEventListener('popstate',loadAdminPage);
loadAdminPage();
