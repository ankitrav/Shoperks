-- Frees the two emails that OUR OWN test claims used on the Store B offer (24 and 30 December), so a reviewer who
-- types an email seen in our video gets a fresh code instead of "You already have this offer" with a used code.
-- Touches only allocations 10 and 11 (deal 5, Store A, already redeemed). Codes, orders and statistics stay as they are.
update public.t_coupon_allocation
   set contact_hash = encode(sha256(convert_to('test-reset:' || id || ':' || contact_hash, 'utf8')), 'hex')
 where id in (10, 11) and deal_id = 5 and host_shop_id = 8 and status = 'redeemed'
   and contact_hash in ('52b326cc2b2e232003fc102eef80bdda015e57cf6d3b315bfdb341cc21da8b50',
                        '6a3a7226779d216ed431e8a3f3ba983369b034cd0185ad8f59137c66312a16fc')
returning id, code, status;
