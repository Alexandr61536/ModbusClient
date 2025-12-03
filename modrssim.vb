dim iteration

dim n

dim runtime

iteration = getregistervalue(3,0)

if (iteration > 30) then

iteration = 0

end if

SetRegisterValue 3, 0, iteration+1

n=1

for n=1 to 1000

SetRegisterValue 3, n, iteration+n

next